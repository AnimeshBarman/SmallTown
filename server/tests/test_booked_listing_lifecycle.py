import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api import properties as properties_api
from api.moderation import router as moderation_router
from database import get_db
from dependencies import get_current_user
from models.db_models import BookedListingHistory


class BookedListingLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.owner = SimpleNamespace(id=uuid4(), fullname="Test Owner", role="owner")
        self.property = SimpleNamespace(
            id=uuid4(),
            owner_id=self.owner.id,
            status="active",
            booked_owner_name=None,
            booked_at=None,
            booked_cleanup_at=None,
            created_at=datetime.now(timezone.utc) - timedelta(days=10),
            image_urls=["https://example.supabase.co/storage/v1/object/public/property-images/photo.webp"],
        )
        self.db = MagicMock()

    def make_client(self, user=None):
        app = FastAPI()
        app.include_router(properties_api.router, prefix="/api/v1/properties")
        app.include_router(moderation_router, prefix="/api/v1")
        app.dependency_overrides[get_db] = lambda: self.db
        if user is not None:
            app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app)

    def set_property_query_result(self, result):
        query = MagicMock()
        query.filter.return_value = query
        query.with_for_update.return_value = query
        query.first.return_value = result
        self.db.query.return_value = query

    def test_owner_marks_listing_booked_and_gets_seven_day_deadline(self):
        self.set_property_query_result(self.property)

        with self.make_client(self.owner) as client:
            response = client.post(f"/api/v1/properties/{self.property.id}/booked")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["status"], "booked")
        booked_at = datetime.fromisoformat(payload["booked_at"].replace("Z", "+00:00"))
        cleanup_at = datetime.fromisoformat(payload["booked_cleanup_at"].replace("Z", "+00:00"))
        self.assertEqual(cleanup_at - booked_at, timedelta(days=7))
        self.assertEqual(self.property.booked_owner_name, "Test Owner")

    def test_other_user_cannot_mark_listing_booked(self):
        self.set_property_query_result(self.property)
        other_user = SimpleNamespace(id=uuid4(), fullname="Other User", role="owner")

        with self.make_client(other_user) as client:
            response = client.post(f"/api/v1/properties/{self.property.id}/booked")

        self.assertEqual(response.status_code, 403)
        self.assertEqual(self.property.status, "active")
        self.db.commit.assert_not_called()

    def test_owner_can_reopen_before_cleanup_deadline(self):
        self.property.status = "booked"
        self.property.booked_owner_name = "Test Owner"
        self.property.booked_at = datetime.now(timezone.utc)
        self.property.booked_cleanup_at = datetime.now(timezone.utc) + timedelta(days=1)
        self.set_property_query_result(self.property)

        with self.make_client(self.owner) as client:
            response = client.delete(f"/api/v1/properties/{self.property.id}/booked")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "active")
        self.assertIsNone(self.property.booked_owner_name)
        self.assertIsNone(self.property.booked_at)
        self.assertIsNone(self.property.booked_cleanup_at)

    def test_owner_cannot_reopen_after_deadline(self):
        self.property.status = "booked"
        self.property.booked_at = datetime.now(timezone.utc) - timedelta(days=8)
        self.property.booked_cleanup_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        self.set_property_query_result(self.property)

        with self.make_client(self.owner) as client:
            response = client.delete(f"/api/v1/properties/{self.property.id}/booked")

        self.assertEqual(response.status_code, 409)
        self.assertEqual(self.property.status, "booked")

    def test_scheduled_cleanup_deletes_images_and_keeps_minimal_history(self):
        now = datetime.now(timezone.utc)
        self.property.status = "booked"
        self.property.booked_owner_name = "Test Owner"
        self.property.booked_at = now - timedelta(days=8)
        self.property.booked_cleanup_at = now - timedelta(days=1)

        query = MagicMock()
        query.filter.return_value = query
        query.order_by.return_value = query
        query.with_for_update.return_value = query
        query.first.side_effect = [self.property, None]
        self.db.query.return_value = query

        with (
            patch.object(properties_api.settings, "BOOKED_LISTING_CLEANUP_TOKEN", "cleanup-secret"),
            patch("api.properties.delete_images_from_storage", new_callable=AsyncMock) as delete_images,
            self.make_client() as client,
        ):
            response = client.post(
                "/api/v1/properties/cleanup-booked",
                headers={"X-Booked-Cleanup-Token": "cleanup-secret"},
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"deleted": 1})
        delete_images.assert_awaited_once_with(self.property.image_urls)
        history = self.db.add.call_args.args[0]
        self.assertIsInstance(history, BookedListingHistory)
        self.assertEqual(history.owner_name, "Test Owner")
        self.assertEqual(history.status, "booked")
        self.assertEqual(history.listed_at, self.property.created_at)
        self.assertEqual(history.booked_at, self.property.booked_at)
        self.assertEqual(history.removed_at.tzinfo, timezone.utc)
        self.db.delete.assert_called_once_with(self.property)
        self.db.commit.assert_called_once()

    def test_cleanup_refuses_invalid_token_and_does_not_touch_database(self):
        with (
            patch.object(properties_api.settings, "BOOKED_LISTING_CLEANUP_TOKEN", "cleanup-secret"),
            self.make_client() as client,
        ):
            response = client.post(
                "/api/v1/properties/cleanup-booked",
                headers={"X-Booked-Cleanup-Token": "wrong-token"},
            )

        self.assertEqual(response.status_code, 401)
        self.db.query.assert_not_called()

    def test_owner_and_admin_can_read_booked_history(self):
        listed_at = datetime.now(timezone.utc) - timedelta(days=14)
        booked_at = listed_at + timedelta(days=7)
        history_record = SimpleNamespace(
            id=uuid4(),
            owner_name="Test Owner",
            status="booked",
            listed_at=listed_at,
            booked_at=booked_at,
            removed_at=booked_at + timedelta(days=7),
        )
        query = MagicMock()
        query.filter.return_value = query
        query.order_by.return_value = query
        query.limit.return_value = query
        query.all.return_value = [history_record]
        self.db.query.return_value = query

        with self.make_client(self.owner) as client:
            owner_response = client.get("/api/v1/properties/booked-history")
        admin_user = SimpleNamespace(id=uuid4(), fullname="Admin", role="admin")
        with self.make_client(admin_user) as client:
            admin_response = client.get("/api/v1/moderation/booked-history")

        self.assertEqual(owner_response.status_code, 200)
        self.assertEqual(admin_response.status_code, 200)
        self.assertEqual(owner_response.json()[0]["owner_name"], "Test Owner")
        self.assertEqual(admin_response.json()[0]["status"], "booked")

    def test_cleanup_keeps_database_record_when_storage_deletion_fails(self):
        now = datetime.now(timezone.utc)
        self.property.status = "booked"
        self.property.booked_owner_name = "Test Owner"
        self.property.booked_at = now - timedelta(days=8)
        self.property.booked_cleanup_at = now - timedelta(days=1)

        query = MagicMock()
        query.filter.return_value = query
        query.order_by.return_value = query
        query.with_for_update.return_value = query
        query.first.return_value = self.property
        self.db.query.return_value = query

        with (
            patch.object(properties_api.settings, "BOOKED_LISTING_CLEANUP_TOKEN", "cleanup-secret"),
            patch(
                "api.properties.delete_images_from_storage",
                new_callable=AsyncMock,
                side_effect=HTTPException(status_code=502, detail="Storage deletion failed."),
            ),
            self.make_client() as client,
        ):
            response = client.post(
                "/api/v1/properties/cleanup-booked",
                headers={"X-Booked-Cleanup-Token": "cleanup-secret"},
            )

        self.assertEqual(response.status_code, 502)
        self.db.add.assert_not_called()
        self.db.delete.assert_not_called()
        self.db.commit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
