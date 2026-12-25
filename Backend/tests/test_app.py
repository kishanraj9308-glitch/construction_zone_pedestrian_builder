import atexit
import importlib
import os
import tempfile
import unittest
from pathlib import Path

from werkzeug.security import check_password_hash


TEST_DIRECTORY = tempfile.TemporaryDirectory()
atexit.register(TEST_DIRECTORY.cleanup)
os.environ["DETOUR_DATABASE_PATH"] = str(Path(TEST_DIRECTORY.name) / "test.sqlite3")

backend = importlib.import_module("Backend.app")


class ConstructionZoneApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        backend.app.config.update(TESTING=True)

    def setUp(self):
        with backend.database_connection() as connection:
            connection.execute("DELETE FROM construction_zones")
            connection.execute("DELETE FROM users")
            connection.execute("DELETE FROM app_metadata WHERE `key` = 'demo_zones_seeded'")
        backend.initialize_database()
        self.client = backend.app.test_client()

    def create_account(self):
        response = self.client.post(
            "/api/auth/signup",
            json={
                "username": "SafeWalker",
                "email": "walker@example.com",
                "password": "WalkSafely123",
            },
        )
        self.assertEqual(response.status_code, 201)
        return response.json["user"]

    def test_auth_pages_link_to_each_other_and_the_dashboard(self):
        dashboard = self.client.get("/")
        login_page = self.client.get("/login")
        signup_page = self.client.get("/signup")

        self.assertEqual(dashboard.status_code, 302)
        self.assertTrue(dashboard.headers["Location"].endswith("/login"))
        self.assertEqual(login_page.status_code, 200)
        self.assertIn(b'href="/signup"', login_page.data)
        self.assertEqual(signup_page.status_code, 200)
        self.assertIn(b'href="/login"', signup_page.data)
        login_page.close()
        signup_page.close()

        self.create_account()
        authenticated_dashboard = self.client.get("/")
        self.assertEqual(authenticated_dashboard.status_code, 200)
        self.assertIn(b'id="live-map"', authenticated_dashboard.data)
        authenticated_dashboard.close()

    def test_seed_zones_are_available(self):
        self.create_account()
        response = self.client.get("/api/zones")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json["zones"]), 3)
        self.assertTrue(all(zone["location"].endswith(", Bhopal") for zone in response.json["zones"]))
        self.assertEqual({zone["source"] for zone in response.json["zones"]}, {"demo"})

    def test_deleted_demo_zone_is_not_reseeded(self):
        with backend.database_connection() as connection:
            connection.execute("DELETE FROM construction_zones WHERE id = 'india-demo-1'")
        backend.initialize_database()

        self.create_account()
        zone_ids = {zone["id"] for zone in self.client.get("/api/zones").json["zones"]}
        self.assertNotIn("india-demo-1", zone_ids)

    def test_existing_database_updates_only_surviving_demo_zones(self):
        self.create_account()
        manual = self.client.post(
            "/api/zones",
            json={"name": "Manual test zone", "location": "Indore", "lat": 22.7196, "lon": 75.8577},
        ).json["zone"]
        with backend.database_connection() as connection:
            connection.execute("UPDATE app_metadata SET value = 'true' WHERE `key` = 'demo_zones_seeded'")
            connection.execute(
                """
                UPDATE construction_zones
                SET name = 'Central Vista roadworks', location = 'Kartavya Path, New Delhi',
                    lat = 28.6218, lon = 77.2231, active = 0, radius = 110
                WHERE id = 'india-demo-1'
                """
            )
            connection.execute("DELETE FROM construction_zones WHERE id = 'india-demo-2'")

        backend.initialize_database()
        backend.initialize_database()

        zones = {zone["id"]: zone for zone in self.client.get("/api/zones").json["zones"]}
        migrated = zones["india-demo-1"]
        self.assertEqual(migrated["name"], "Bharat Bhavan sample zone")
        self.assertEqual(migrated["location"], "Shyamla Hills, Bhopal")
        self.assertEqual((migrated["lat"], migrated["lon"]), (23.24659, 77.39281))
        self.assertFalse(migrated["active"])
        self.assertEqual(migrated["radius"], 110)
        self.assertNotIn("india-demo-2", zones)
        self.assertEqual(zones[manual["id"]], manual)

    def test_zone_crud_persists_changes(self):
        self.create_account()
        created = self.client.post(
            "/api/zones",
            json={
                "name": "Test roadworks",
                "location": "Bharat Bhavan, Bhopal",
                "lat": 23.24659,
                "lon": 77.39281,
                "active": True,
            },
        )
        self.assertEqual(created.status_code, 201)
        zone_id = created.json["zone"]["id"]
        self.assertEqual(created.json["zone"]["location"], "Bharat Bhavan, Bhopal")
        self.assertEqual(created.json["zone"]["source"], "manual")

        updated = self.client.patch(f"/api/zones/{zone_id}", json={"active": False})
        self.assertEqual(updated.status_code, 200)
        self.assertFalse(updated.json["zone"]["active"])

        listed = self.client.get("/api/zones")
        self.assertFalse(next(zone for zone in listed.json["zones"] if zone["id"] == zone_id)["active"])

        deleted = self.client.delete(f"/api/zones/{zone_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertNotIn(zone_id, {zone["id"] for zone in self.client.get("/api/zones").json["zones"]})

    def test_invalid_coordinates_and_missing_zone_are_rejected(self):
        self.create_account()
        invalid = self.client.post(
            "/api/zones",
            json={"name": "Bad location", "location": "Nowhere", "lat": 95, "lon": 77},
        )
        self.assertEqual(invalid.status_code, 400)
        self.assertIn("Latitude", invalid.json["error"])

        missing = self.client.patch("/api/zones/not-a-zone", json={"active": False})
        self.assertEqual(missing.status_code, 404)

    def test_zone_api_requires_authentication(self):
        response = self.client.get("/api/zones")

        self.assertEqual(response.status_code, 401)
        self.assertIn("sign in", response.json["error"].lower())

    def test_signup_hashes_password_and_login_creates_session(self):
        created = self.client.post(
            "/api/auth/signup",
            json={
                "username": "SafeWalker",
                "email": "walker@example.com",
                "password": "WalkSafely123",
            },
        )
        self.assertEqual(created.status_code, 201)
        self.assertNotIn("password", created.json["user"])

        with backend.database_connection() as connection:
            user = connection.execute(
                "SELECT password_hash FROM users WHERE email = ?",
                ("walker@example.com",),
            ).fetchone()
        self.assertNotEqual(user["password_hash"], "WalkSafely123")
        self.assertTrue(check_password_hash(user["password_hash"], "WalkSafely123"))
        self.assertEqual(self.client.get("/api/auth/me").status_code, 200)

        self.client.post("/api/auth/logout")
        self.assertEqual(self.client.get("/api/zones").status_code, 401)
        self.assertTrue(self.client.get("/").headers["Location"].endswith("/login"))
        login = self.client.post(
            "/api/auth/login",
            json={"identifier": "WALKER@example.com", "password": "WalkSafely123"},
        )
        self.assertEqual(login.status_code, 200)
        self.assertEqual(self.client.get("/api/zones").status_code, 200)

    def test_signup_rejects_duplicate_accounts_and_weak_passwords(self):
        self.create_account()
        duplicate = self.client.post(
            "/api/auth/signup",
            json={
                "username": "safewalker",
                "email": "another@example.com",
                "password": "WalkSafely123",
            },
        )
        weak_password = self.client.post(
            "/api/auth/signup",
            json={
                "username": "NewWalker",
                "email": "new@example.com",
                "password": "short",
            },
        )

        self.assertEqual(duplicate.status_code, 409)
        self.assertEqual(weak_password.status_code, 400)


if __name__ == "__main__":
    unittest.main()
