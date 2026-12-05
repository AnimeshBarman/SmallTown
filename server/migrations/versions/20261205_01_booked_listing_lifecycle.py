"""Track booked listing deadlines and retain minimal lifecycle history.

Revision ID: 20261205_01
Revises: 20261106_01
Create Date: 2026-12-05
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261205_01"
down_revision = "20261106_01"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "properties",
        sa.Column("booked_owner_name", sa.String(), nullable=True),
    )
    op.add_column(
        "properties",
        sa.Column("booked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "properties",
        sa.Column("booked_cleanup_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_properties_booked_cleanup_at",
        "properties",
        ["booked_cleanup_at"],
        postgresql_where=sa.text("booked_cleanup_at IS NOT NULL"),
    )
    op.create_table(
        "booked_listing_history",
        sa.Column("id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("owner_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("owner_name", sa.String(), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("listed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("booked_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["owner_id"], ["profiles.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_booked_listing_history_owner_removed",
        "booked_listing_history",
        ["owner_id", "removed_at"],
    )
    op.create_index(
        "ix_booked_listing_history_removed_at",
        "booked_listing_history",
        ["removed_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_booked_listing_history_removed_at", table_name="booked_listing_history")
    op.drop_index("ix_booked_listing_history_owner_removed", table_name="booked_listing_history")
    op.drop_table("booked_listing_history")
    op.drop_index("ix_properties_booked_cleanup_at", table_name="properties")
    op.drop_column("properties", "booked_cleanup_at")
    op.drop_column("properties", "booked_at")
    op.drop_column("properties", "booked_owner_name")
