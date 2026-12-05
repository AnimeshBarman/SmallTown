import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.moderation import router as moderation_router
from database import get_db
from dependencies import get_current_user


class AdminCityTests(unittest.TestCase):
    def setUp(self):
        self.admin = SimpleNamespace(id=uuid4(), role="admin")
        self.db = MagicMock()
        self.db.query.return_value.filter.return_value.first.return_value = None
        self.db.refresh.side_effect = lambda city: setattr(city, "id", city.id or uuid4())

    def make_client(self, user=None):
        app = FastAPI()
        app.include_router(moderation_router, prefix="/api/v1")
        app.dependency_overrides[get_db] = lambda: self.db
        if user is not None:
            app.dependency_overrides[get_current_user] = lambda: user
        return TestClient(app)

    def test_admin_can_create_active_city_with_map_center(self):
        with self.make_client(self.admin) as client:
            response = client.post(
                "/api/v1/moderation/cities",
                json={
                    "name": "  Hill Town ",
                    "state": "West Bengal",
                    "center_latitude": 26.71,
                    "center_longitude": 88.43,
                },
            )

        self.assertEqual(response.status_code, 201)
        payload = response.json()
        self.assertEqual(payload["name"], "Hill Town")
        self.assertEqual(payload["state"], "West Bengal")
        self.assertTrue(payload["is_active"])
        self.assertAlmostEqual(payload["center_latitude"], 26.71)
        self.assertAlmostEqual(payload["center_longitude"], 88.43)
        created_city = self.db.add.call_args.args[0]
        self.assertTrue(created_city.is_active)
        self.db.commit.assert_called_once()

    def test_duplicate_city_name_is_rejected_case_insensitively(self):
        self.db.query.return_value.filter.return_value.first.return_value = SimpleNamespace(
            id=uuid4(),
        )

        with self.make_client(self.admin) as client:
            response = client.post(
                "/api/v1/moderation/cities",
                json={
                    "name": "cooch behar",
                    "state": "West Bengal",
                    "center_latitude": 26.32,
                    "center_longitude": 89.45,
                },
            )

        self.assertEqual(response.status_code, 409)
        self.db.add.assert_not_called()
        self.db.commit.assert_not_called()

    def test_non_admin_cannot_create_city(self):
        user = SimpleNamespace(id=uuid4(), role="owner")

        with self.make_client(user) as client:
            response = client.post(
                "/api/v1/moderation/cities",
                json={
                    "name": "Hill Town",
                    "state": "West Bengal",
                    "center_latitude": 26.71,
                    "center_longitude": 88.43,
                },
            )

        self.assertEqual(response.status_code, 403)
        self.db.execute.assert_not_called()
        self.db.add.assert_not_called()

    def test_city_center_outside_valid_coordinate_range_is_rejected(self):
        with self.make_client(self.admin) as client:
            response = client.post(
                "/api/v1/moderation/cities",
                json={
                    "name": "Hill Town",
                    "state": "West Bengal",
                    "center_latitude": 91,
                    "center_longitude": 88.43,
                },
            )

        self.assertEqual(response.status_code, 422)
        self.db.execute.assert_not_called()
        self.db.add.assert_not_called()


if __name__ == "__main__":
    unittest.main()
