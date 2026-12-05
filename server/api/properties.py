from datetime import datetime, timedelta, timezone
import hashlib
import hmac
from fastapi import APIRouter, Depends, HTTPException, File, Header, UploadFile, status, Query, Request
from sqlalchemy.orm import Session
from sqlalchemy import and_, cast, func, or_, text
from sqlalchemy.dialects.postgresql import insert
from typing import List, Literal
from geoalchemy2 import Geography, Geometry
from geoalchemy2.elements import WKTElement

import sys
import os
from uuid import UUID
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from database import get_db
from config import settings
from models.db_models import (
    BookedListingHistory,
    City,
    ListingDeletionNotice,
    Property,
    PropertyView,
    Profile,
    SavedProperty,
)
from schemas.property_schema import (
    BookingStatusResponse,
    OwnerPropertyResponse,
    PropertyCreate,
    PropertyDetailResponse,
    PropertyPageResponse,
    PropertyContactResponse,
    PropertyResponse,
    PropertyUpdate,
    OwnerPropertyDetailResponse,
)
from schemas.moderation_schema import (
    BookedListingHistoryResponse,
    OwnerListingDeletionNoticeResponse,
)
from services.storage_service import (process_and_upload_image, delete_images_from_storage)
from rate_limiter import rate_limit_contact_reveal, rate_limit_image_upload

from dependencies import get_current_user
from security import SECRET_KEY


router = APIRouter()
LISTINGS_PER_DAY_LIMIT = 3
LISTING_RATE_WINDOW = timedelta(hours=24)
BOOKED_LISTING_RETENTION = timedelta(days=7)


def _booked_history_record(
    property_record: Property,
    removed_at: datetime,
) -> BookedListingHistory | None:
    if property_record.booked_at is None:
        return None
    return BookedListingHistory(
        owner_id=property_record.owner_id,
        owner_name=property_record.booked_owner_name or "Name unavailable",
        status="booked",
        listed_at=property_record.created_at,
        booked_at=property_record.booked_at,
        removed_at=removed_at,
    )


def _listing_quota(db: Session, owner_id) -> dict:
    now = datetime.now(timezone.utc)
    window_start = now - LISTING_RATE_WINDOW
    recent_listings = db.query(Property).filter(
        Property.owner_id == owner_id,
        Property.created_at >= window_start,
    )
    count = recent_listings.count()
    oldest_listing = (
        recent_listings.order_by(Property.created_at.asc()).first()
        if count >= LISTINGS_PER_DAY_LIMIT
        else None
    )
    resets_at = None
    if oldest_listing and oldest_listing.created_at:
        created_at = oldest_listing.created_at
        if created_at.tzinfo is None:
            created_at = created_at.replace(tzinfo=timezone.utc)
        resets_at = (created_at + LISTING_RATE_WINDOW).isoformat()

    return {
        "limit": LISTINGS_PER_DAY_LIMIT,
        "used": count,
        "remaining": max(0, LISTINGS_PER_DAY_LIMIT - count),
        "resets_at": resets_at,
    }


def _enforce_listing_quota(db: Session, owner_id) -> None:
    quota = _listing_quota(db, owner_id)
    if quota["remaining"] == 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                "You can publish up to 3 listings in a rolling 24-hour period. "
                f"Try again after {quota['resets_at']}."
            ),
            headers={"Retry-After": "86400"},
        )


def _property_rows(
    db: Session,
    query,
    *,
    limit: int | None = None,
    offset: int = 0,
    include_owner_moderation: bool = False,
):
    query = query.outerjoin(Profile, Profile.id == Property.owner_id).with_entities(
        Property,
        func.ST_Y(cast(Property.coordinates, Geometry)).label("latitude"),
        func.ST_X(cast(Property.coordinates, Geometry)).label("longitude"),
        Profile.fullname.label("owner_name"),
    )
    if limit is not None:
        query = query.limit(limit).offset(offset)
    property_rows = query.all()
    rows = []
    for property_record, latitude, longitude, owner_name in property_rows:
        row = {
            **PropertyResponse.model_validate(property_record).model_dump(),
            "latitude": latitude if include_owner_moderation else round(latitude, 3) if latitude is not None else None,
            "longitude": longitude if include_owner_moderation else round(longitude, 3) if longitude is not None else None,
            "address": property_record.address if include_owner_moderation else None,
            "owner_name": owner_name,
        }
        if include_owner_moderation:
            row["moderation_reason"] = property_record.moderation_reason
            row["moderated_at"] = property_record.moderated_at
            row["contact_sharing_consent"] = property_record.contact_sharing_consent
            row["booked_at"] = property_record.booked_at
            row["booked_cleanup_at"] = property_record.booked_cleanup_at
        rows.append(row)
    return rows


@router.get("/cities")
def get_cities(db: Session = Depends(get_db)):
    return db.query(City).filter(City.is_active.is_(True)).order_by(City.name).all()


@router.get("/", response_model=PropertyPageResponse)
@router.get("", response_model=PropertyPageResponse)
def get_all_properties(
    city: str = Query("Cooch Behar", min_length=2, max_length=100),
    sort: Literal["newest", "oldest", "price_asc"] = Query("newest"),
    limit: int = Query(12, ge=1, le=24),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
):
    active_city = db.query(City.id).filter(
        func.lower(City.name) == city.lower(),
        City.is_active.is_(True),
    ).first()
    if active_city is None:
        raise HTTPException(status_code=404, detail="City is not currently available.")

    city_match = func.lower(Property.city) == city.lower()
    if city.lower() == "cooch behar":
        cooch_behar_bounds = cast(
            func.ST_SetSRID(func.ST_MakeEnvelope(88.7, 25.9, 89.85, 26.75), 4326),
            Geography,
        )
        city_match = or_(
            city_match,
            and_(
                Property.city.is_(None),
                func.ST_Intersects(Property.coordinates, cooch_behar_bounds),
            ),
        )

    base_query = (
        db.query(Property)
        .filter(Property.status == "active", city_match)
    )
    total = base_query.count()
    if sort == "oldest":
        query = base_query.order_by(Property.created_at.asc())
    elif sort == "price_asc":
        query = base_query.order_by(Property.price.asc(), Property.created_at.desc())
    else:
        query = base_query.order_by(Property.created_at.desc())
    return {
        "items": _property_rows(db, query, limit=limit, offset=offset),
        "total": total,
        "limit": limit,
        "offset": offset,
    }


@router.get("/mine", response_model=List[OwnerPropertyResponse])
def get_my_properties(
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    query = (
        db.query(Property)
        .filter(Property.owner_id == current_user.id)
        .order_by(Property.created_at.desc())
    )
    return _property_rows(db, query, include_owner_moderation=True)


@router.get("/saved", response_model=List[PropertyResponse])
def get_saved_properties(
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    query = (
        db.query(Property)
        .join(SavedProperty, SavedProperty.property_id == Property.id)
        .filter(SavedProperty.user_id == current_user.id, Property.status == "active")
        .order_by(SavedProperty.created_at.desc())
    )
    return _property_rows(db, query)


@router.get(
    "/deletion-notices",
    response_model=List[OwnerListingDeletionNoticeResponse],
)
def get_my_listing_deletion_notices(
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    return (
        db.query(ListingDeletionNotice)
        .filter(ListingDeletionNotice.owner_id == current_user.id)
        .order_by(ListingDeletionNotice.deleted_at.desc())
        .limit(100)
        .all()
    )


@router.get(
    "/booked-history",
    response_model=List[BookedListingHistoryResponse],
)
def get_my_booked_listing_history(
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    return (
        db.query(BookedListingHistory)
        .filter(BookedListingHistory.owner_id == current_user.id)
        .order_by(BookedListingHistory.removed_at.desc())
        .limit(100)
        .all()
    )


@router.get("/listing-quota")
def get_listing_quota(
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    return _listing_quota(db, current_user.id)


@router.get("/{property_id}/saved")
def is_property_saved(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    saved = db.query(SavedProperty.user_id).filter(
        SavedProperty.user_id == current_user.id,
        SavedProperty.property_id == property_id,
    ).first()
    return {"saved": saved is not None}


@router.get("/{property_id}", response_model=PropertyDetailResponse)
def get_property_detail(property_id: UUID, db: Session = Depends(get_db)):
    row = (
        db.query(
            Property,
            func.ST_Y(cast(Property.coordinates, Geometry)).label("latitude"),
            func.ST_X(cast(Property.coordinates, Geometry)).label("longitude"),
            Profile.fullname.label("owner_name"),
        )
        .outerjoin(Profile, Profile.id == Property.owner_id)
        .filter(Property.id == property_id, Property.status == "active")
        .first()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Property not found")

    property_record, latitude, longitude, owner_name = row
    return {
        **PropertyResponse.model_validate(property_record).model_dump(),
        "latitude": round(latitude, 3) if latitude is not None else None,
        "longitude": round(longitude, 3) if longitude is not None else None,
        "address": None,
        "owner_name": owner_name,
    }


@router.get("/{property_id}/contact", response_model=PropertyContactResponse)
async def reveal_property_contact(
    property_id: UUID,
    request: Request,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    await rate_limit_contact_reveal(request, str(current_user.id))
    property_record = db.query(Property).filter(
        Property.id == property_id,
        Property.status == "active",
    ).first()
    if property_record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Property not found.")
    return {
        "contact_phone": property_record.contact_phone
        if property_record.contact_sharing_consent
        else None
    }


@router.get("/{property_id}/manage", response_model=OwnerPropertyDetailResponse)
def get_property_for_management(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    property_record = db.query(Property).filter(Property.id == property_id).first()
    if property_record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Property not found.")
    if property_record.owner_id != current_user.id and current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to manage this property.")

    coordinates = db.query(
        func.ST_Y(cast(Property.coordinates, Geometry)).label("latitude"),
        func.ST_X(cast(Property.coordinates, Geometry)).label("longitude"),
    ).filter(Property.id == property_id).first()
    owner_name = db.query(Profile.fullname).filter(Profile.id == property_record.owner_id).scalar()
    return {
        **PropertyResponse.model_validate(property_record).model_dump(),
        "latitude": coordinates.latitude if coordinates is not None else None,
        "longitude": coordinates.longitude if coordinates is not None else None,
        "owner_name": owner_name,
        "contact_phone": property_record.contact_phone,
        "contact_sharing_consent": property_record.contact_sharing_consent,
        "moderation_reason": property_record.moderation_reason,
        "moderated_at": property_record.moderated_at,
        "booked_at": property_record.booked_at,
        "booked_cleanup_at": property_record.booked_cleanup_at,
    }


@router.post(
    "/{property_id}/booked",
    response_model=BookingStatusResponse,
)
def mark_property_booked(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    property_record = (
        db.query(Property)
        .filter(Property.id == property_id)
        .with_for_update()
        .first()
    )
    if property_record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Property not found.")
    if property_record.owner_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to manage this property.")
    if property_record.status != "active":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only a public listing can be marked as booked.",
        )

    now = datetime.now(timezone.utc)
    property_record.status = "booked"
    property_record.booked_owner_name = current_user.fullname or "Name not set"
    property_record.booked_at = now
    property_record.booked_cleanup_at = now + BOOKED_LISTING_RETENTION
    db.commit()
    db.refresh(property_record)
    return property_record


@router.delete(
    "/{property_id}/booked",
    response_model=BookingStatusResponse,
)
def reopen_booked_property(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    property_record = (
        db.query(Property)
        .filter(Property.id == property_id)
        .with_for_update()
        .first()
    )
    if property_record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Property not found.")
    if property_record.owner_id != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Not authorized to manage this property.")
    if property_record.status != "booked" or property_record.booked_cleanup_at is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This listing is not waiting for booked-listing cleanup.",
        )

    cleanup_at = property_record.booked_cleanup_at
    if cleanup_at.tzinfo is None:
        cleanup_at = cleanup_at.replace(tzinfo=timezone.utc)
    if cleanup_at <= datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="The cleanup deadline has passed. This listing can no longer be reopened.",
        )

    property_record.status = "active"
    property_record.booked_owner_name = None
    property_record.booked_at = None
    property_record.booked_cleanup_at = None
    db.commit()
    db.refresh(property_record)
    return property_record


@router.post("/cleanup-booked")
async def cleanup_booked_listings(
    x_booked_cleanup_token: str | None = Header(default=None, alias="X-Booked-Cleanup-Token"),
    db: Session = Depends(get_db),
):
    configured_token = settings.BOOKED_LISTING_CLEANUP_TOKEN
    if not configured_token:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Booked-listing cleanup is not configured.",
        )
    if not x_booked_cleanup_token or not hmac.compare_digest(x_booked_cleanup_token, configured_token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid cleanup token.",
        )

    now = datetime.now(timezone.utc)
    deleted_count = 0
    while True:
        property_record = (
            db.query(Property)
            .filter(
                Property.status.in_(("booked", "removed")),
                Property.booked_cleanup_at.isnot(None),
                Property.booked_cleanup_at <= now,
            )
            .order_by(Property.booked_cleanup_at)
            .with_for_update(skip_locked=True)
            .first()
        )
        if property_record is None:
            break
        if property_record.status == "booked" and property_record.booked_at is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A booked listing is missing its booking timestamp; cleanup was stopped.",
            )

        history_record = _booked_history_record(property_record, now)
        if history_record is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A due listing is missing its booking timestamp; cleanup was stopped.",
            )
        await delete_images_from_storage(property_record.image_urls or [])
        db.add(history_record)
        db.delete(property_record)
        db.commit()
        deleted_count += 1

    return {"deleted": deleted_count}


@router.post("/upload-images")
async def upload_property_images(
    request: Request,
    files: list[UploadFile] = File(..., description="Upload up to 3 images"),
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
    ):
    if len(files) > 3:
        raise HTTPException(status_code=400, detail="Maximum of 3 images allowed per property.")
    if not files:
        raise HTTPException(status_code=400, detail="No images provided.")
    _enforce_listing_quota(db, current_user.id)
    await rate_limit_image_upload(request, str(current_user.id))

    uploaded_urls = []

    try:
        for file in files:
            url = await process_and_upload_image(file)
            uploaded_urls.append(url)

    except Exception:
        if uploaded_urls:
            await delete_images_from_storage(uploaded_urls)
        raise
            
    return {
        "message": "Images successfully processed and uploaded.",
        "urls": uploaded_urls
    }



@router.post("/create-property", response_model=PropertyResponse, status_code=status.HTTP_201_CREATED)
def create_property(
    property_data: PropertyCreate, 
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
    ):
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:lock_key))"),
        {"lock_key": f"smalltown:listing-limit:{current_user.id}"},
    )
    _enforce_listing_quota(db, current_user.id)
    city = db.query(City).filter(
        func.lower(City.name) == property_data.city.lower(),
        City.is_active.is_(True),
    ).first()
    if city is None:
        raise HTTPException(status_code=422, detail="Choose a city from the available list.")
    try:
        point_str = f"POINT({property_data.longitude} {property_data.latitude})"
        new_property = Property(
            owner_id=current_user.id,
            title=property_data.title,
            area=property_data.area,
            address=property_data.address,
            city=city.name,
            contact_phone=property_data.contact_phone,
            contact_sharing_consent=property_data.contact_sharing_consent,
            description=property_data.description,
            type=property_data.type,
            price=property_data.price,
            image_urls=property_data.image_urls,
            coordinates=WKTElement(point_str, srid=4326)
        )

        db.add(new_property)
        db.commit()
        db.refresh(new_property)
        
        return new_property

    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=400, detail=f"Error creating property: {str(e)}")


@router.patch("/{property_id}", response_model=PropertyResponse)
def update_property(
    property_id: UUID,
    property_data: PropertyUpdate,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    property_record = db.query(Property).filter(Property.id == property_id).first()
    if property_record is None:
        raise HTTPException(status_code=404, detail="Property not found.")
    if property_record.owner_id != current_user.id and current_user.role != "admin":
        raise HTTPException(status_code=403, detail="Not authorized to edit this property.")
    if property_record.status == "booked":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Reopen this booked listing before editing it.",
        )

    changes = property_data.model_dump(exclude_unset=True)
    if not changes:
        raise HTTPException(status_code=422, detail="Provide at least one field to update.")
    for required_field in ("title", "address", "city", "type", "price"):
        if required_field in changes and changes[required_field] is None:
            raise HTTPException(
                status_code=422,
                detail=f"{required_field.replace('_', ' ').capitalize()} cannot be empty.",
            )

    if ("latitude" in changes) != ("longitude" in changes):
        raise HTTPException(
            status_code=422,
            detail="Latitude and longitude must be updated together.",
        )

    if "city" in changes:
        city = db.query(City).filter(
            func.lower(City.name) == changes["city"].lower(),
            City.is_active.is_(True),
        ).first()
        if city is None:
            raise HTTPException(status_code=422, detail="Choose a city from the available list.")
        changes["city"] = city.name

    latitude = changes.pop("latitude", None)
    longitude = changes.pop("longitude", None)
    for field, value in changes.items():
        setattr(property_record, field, value)
    if latitude is not None and longitude is not None:
        property_record.coordinates = WKTElement(
            f"POINT({longitude} {latitude})",
            srid=4326,
        )

    db.commit()
    db.refresh(property_record)
    return property_record



@router.delete("/{property_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_property(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user)
):
    property_record = (
        db.query(Property)
        .filter(Property.id == property_id)
        .with_for_update()
        .first()
    )
    
    if not property_record:
        raise HTTPException(status_code=404, detail="Property not found")
        
    if property_record.owner_id != current_user.id:
        if current_user.role == "admin":
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Use the admin panel to restrict a listing so the owner can see the reason.",
            )
        raise HTTPException(status_code=403, detail="Not authorized to delete this property.")

    if property_record.image_urls:
        await delete_images_from_storage(property_record.image_urls)

    history_record = _booked_history_record(property_record, datetime.now(timezone.utc))
    if history_record is not None:
        db.add(history_record)
    db.delete(property_record)
    db.commit()
    return None


@router.post("/{property_id}/save", status_code=status.HTTP_201_CREATED)
def save_property(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    property_record = db.query(Property.id).filter(
        Property.id == property_id,
        Property.status == "active",
    ).first()
    if property_record is None:
        raise HTTPException(status_code=404, detail="Property not found")

    db.execute(
        insert(SavedProperty)
        .values(user_id=current_user.id, property_id=property_id)
        .on_conflict_do_nothing()
    )
    db.commit()
    return {"saved": True}


@router.delete("/{property_id}/save", status_code=status.HTTP_204_NO_CONTENT)
def unsave_property(
    property_id: UUID,
    db: Session = Depends(get_db),
    current_user: Profile = Depends(get_current_user),
):
    db.query(SavedProperty).filter(
        SavedProperty.user_id == current_user.id,
        SavedProperty.property_id == property_id,
    ).delete(synchronize_session=False)
    db.commit()
    return None


@router.post("/{property_id}/view")
def count_property_view(
    property_id: UUID,
    request: Request,
    db: Session = Depends(get_db),
):
    property_record = db.query(Property).filter(
        Property.id == property_id,
        Property.status == "active",
    ).first()
    if property_record is None:
        raise HTTPException(status_code=404, detail="Property not found")

    client_ip = request.client.host if request.client else "unknown"
    user_agent = request.headers.get("user-agent", "")
    visitor_id = request.headers.get("x-visitor-id")
    try:
        visitor_identity = str(UUID(visitor_id)) if visitor_id else f"{client_ip}|{user_agent}"
    except ValueError:
        visitor_identity = f"{client_ip}|{user_agent}"
    viewed_on = datetime.now(timezone.utc).date()
    visitor_hash = hmac.new(
        SECRET_KEY.encode(),
        f"{visitor_identity}|{viewed_on.isoformat()}".encode(),
        hashlib.sha256,
    ).hexdigest()

    db.query(PropertyView).filter(
        PropertyView.property_id == property_id,
        PropertyView.viewed_on < viewed_on - timedelta(days=30),
    ).delete(synchronize_session=False)
    result = db.execute(
        insert(PropertyView)
        .values(
            property_id=property_id,
            visitor_hash=visitor_hash,
            viewed_on=viewed_on,
        )
        .on_conflict_do_nothing()
        .returning(PropertyView.property_id)
    )
    if result.scalar_one_or_none() is not None:
        db.query(Property).filter(Property.id == property_id).update(
            {Property.view_count: Property.view_count + 1},
            synchronize_session=False,
        )
    db.commit()
    current_count = db.query(Property.view_count).filter(Property.id == property_id).scalar()
    return {"view_count": current_count}
