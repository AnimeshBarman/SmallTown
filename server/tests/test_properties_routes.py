import unittest
from types import SimpleNamespace
from uuid import uuid4
from unittest.mock import MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.properties import router as properties_router
from database import get_db


class PublicPropertiesRouteTests(unittest.TestCase):
    def test_listings_paths_with_and_without_trailing_slash_do_not_redirect(self):
        city_query = MagicMock()
        city_query.filter.return_value.first.return_value = SimpleNamespace(id=uuid4())

        property_query = MagicMock()
        property_query.filter.return_value = property_query
        property_query.count.return_value = 0
        property_query.order_by.return_value = property_query
        (
            property_query.outerjoin.return_value
            .with_entities.return_value
            .limit.return_value
            .offset.return_value
            .all.return_value
        ) = []

        db = MagicMock()
        db.query.side_effect = [city_query, property_query] * 2
        app = FastAPI()
        app.include_router(properties_router, prefix="/api/v1/properties")
        app.dependency_overrides[get_db] = lambda: db

        with TestClient(app) as client:
            for path in ("/api/v1/properties", "/api/v1/properties/"):
                with self.subTest(path=path):
                    response = client.get(path, follow_redirects=False)
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["items"], [])


if __name__ == "__main__":
    unittest.main()
