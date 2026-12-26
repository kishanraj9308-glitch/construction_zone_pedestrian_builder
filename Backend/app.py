import json
import math
import os
import re
import secrets
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import timedelta
from functools import wraps
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pymysql
from flask import Flask, jsonify, redirect, request, send_from_directory, session, url_for
from pymysql.constants import CLIENT
from werkzeug.exceptions import HTTPException
from werkzeug.security import check_password_hash, generate_password_hash


PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = PROJECT_ROOT / "Frontend"
SCHEMA_PATH = PROJECT_ROOT / "Database" / "schema.sql"
SEED_PATH = PROJECT_ROOT / "Database" / "seed.json"
DATABASE_PATH = Path(
    os.environ.get(
        "DETOUR_DATABASE_PATH",
        str(
            Path(os.environ["RAILWAY_VOLUME_MOUNT_PATH"]) / "detour_builder.sqlite3"
            if os.environ.get("RAILWAY_VOLUME_MOUNT_PATH")
            else PROJECT_ROOT / "Database" / "detour_builder.sqlite3"
        ),
    )
)

MYSQL_URL = os.environ.get("MYSQL_URL")
if MYSQL_URL:
    SCHEMA_PATH = PROJECT_ROOT / "Database" / "schema_mysql.sql"
INTEGRITY_ERRORS = (sqlite3.IntegrityError, pymysql.IntegrityError)

app = Flask(__name__)
secret_key = os.environ.get("FLASK_SECRET_KEY")
if not secret_key:
    if os.environ.get("RAILWAY_ENVIRONMENT_NAME"):
        raise RuntimeError("Set FLASK_SECRET_KEY in Railway before starting the application.")
    secret_key = secrets.token_hex(32)
    app.logger.warning("FLASK_SECRET_KEY is unset; active sessions will reset when the server restarts.")

if (
    os.environ.get("RAILWAY_ENVIRONMENT_NAME")
    and not MYSQL_URL
    and not os.environ.get("RAILWAY_VOLUME_MOUNT_PATH")
):
    raise RuntimeError("Set MYSQL_URL, or attach a Railway volume to persist the SQLite database.")

app.config.update(
    SECRET_KEY=secret_key,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.environ.get("SESSION_COOKIE_SECURE", "false").lower() == "true",
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
    MAX_CONTENT_LENGTH=16 * 1024,
)


class MySQLConnection:
    """Gives PyMySQL the parts of the sqlite3 connection interface used here."""

    def __init__(self, url):
        parts = urlsplit(url)
        self.raw = pymysql.connect(
            host=parts.hostname,
            port=parts.port or 3306,
            user=unquote(parts.username or ""),
            password=unquote(parts.password or ""),
            database=parts.path.lstrip("/"),
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor,
            connect_timeout=10,
            # Count matched rows, not changed rows, as SQLite does.
            client_flag=CLIENT.FOUND_ROWS,
        )

    def execute(self, query, parameters=None):
        cursor = self.raw.cursor()
        query = query.replace("INSERT OR IGNORE", "INSERT IGNORE")
        if parameters is not None:
            query = query.replace("?", "%s")
        cursor.execute(query, parameters)
        return cursor

    def executescript(self, script):
        for statement in script.split(";"):
            if statement.strip():
                self.execute(statement)

    def commit(self):
        self.raw.commit()

    def rollback(self):
        self.raw.rollback()

    def close(self):
        self.raw.close()


@contextmanager
def database_connection():
    if MYSQL_URL:
        connection = MySQLConnection(MYSQL_URL)
    else:
        DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(DATABASE_PATH, timeout=10)
        connection.row_factory = sqlite3.Row
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_database():
    schema = SCHEMA_PATH.read_text(encoding="utf-8")
    demo_zones = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    with database_connection() as connection:
        connection.executescript(schema)
        seeded = connection.execute(
            "SELECT value FROM app_metadata WHERE `key` = ?",
            ("demo_zones_seeded",),
        ).fetchone()
        if seeded is not None and seeded["value"] != "true":
            return

        for zone in demo_zones:
            fields = (zone["name"], zone["location"], zone["lat"], zone["lon"], zone["id"])
            if seeded is None:
                connection.execute(
                    """
                    INSERT OR IGNORE INTO construction_zones
                        (name, location, lat, lon, id, active, radius)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (*fields, zone["active"], zone["radius"]),
                )
            else:
                # Move existing sample rows without restoring any samples a user removed.
                connection.execute(
                    "UPDATE construction_zones SET name = ?, location = ?, lat = ?, lon = ? WHERE id = ?",
                    fields,
                )

        if seeded is None:
            connection.execute(
                "INSERT OR IGNORE INTO app_metadata (`key`, value) VALUES (?, ?)",
                ("demo_zones_seeded", "bhopal"),
            )
        else:
            connection.execute(
                "UPDATE app_metadata SET value = ? WHERE `key` = ?",
                ("bhopal", "demo_zones_seeded"),
            )


def serialize_zone(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "location": row["location"],
        "lat": row["lat"],
        "lon": row["lon"],
        "active": bool(row["active"]),
        "radius": row["radius"],
        "source": "demo" if row["id"].startswith("india-demo-") else "manual",
        "created_at": row["created_at"],
    }


def invalid_zone(message):
    return jsonify({"error": message}), 400


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if not isinstance(session.get("user_id"), int):
            return jsonify({"error": "Please sign in to continue."}), 401
        return view(*args, **kwargs)

    return wrapped


def valid_json_object():
    payload = request.get_json()
    if not isinstance(payload, dict):
        return None
    return payload


@app.errorhandler(HTTPException)
def handle_http_error(error):
    return jsonify({"error": error.description}), error.code


@app.errorhandler(sqlite3.Error)
@app.errorhandler(pymysql.MySQLError)
def handle_database_error(error):
    app.logger.exception("Database operation failed")
    return jsonify({"error": "The database operation failed. Please try again."}), 500


@app.get("/")
def index():
    if not isinstance(session.get("user_id"), int):
        return redirect(url_for("login_page"))
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.get("/login")
def login_page():
    if isinstance(session.get("user_id"), int):
        return redirect(url_for("index"))
    return send_from_directory(FRONTEND_DIR, "login.html")


@app.get("/signup")
def signup_page():
    if isinstance(session.get("user_id"), int):
        return redirect(url_for("index"))
    return send_from_directory(FRONTEND_DIR, "signup.html")


@app.get("/assets/<path:filename>")
def frontend_asset(filename):
    return send_from_directory(FRONTEND_DIR / "assets", filename)


@app.get("/api/health")
def health():
    with database_connection() as connection:
        connection.execute("SELECT 1").fetchone()
    return jsonify({"status": "ok", "database": "mysql" if MYSQL_URL else "sqlite"})


@app.post("/api/auth/signup")
def signup():
    payload = valid_json_object()
    if payload is None:
        return jsonify({"error": "Request body must be a JSON object."}), 400

    username = payload.get("username")
    email = payload.get("email")
    password = payload.get("password")
    if not isinstance(username, str) or not re.fullmatch(r"[A-Za-z0-9_]{3,32}", username.strip()):
        return jsonify({"error": "Username must be 3–32 characters using letters, numbers, or underscores."}), 400
    if (
        not isinstance(email, str)
        or len(email.strip()) > 254
        or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email.strip())
    ):
        return jsonify({"error": "Enter a valid email address."}), 400
    if not isinstance(password, str) or len(password) < 8 or len(password) > 256:
        return jsonify({"error": "Password must be between 8 and 256 characters."}), 400

    username = username.strip()
    email = email.strip().lower()
    password_hash = generate_password_hash(password)
    try:
        with database_connection() as connection:
            cursor = connection.execute(
                "INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)",
                (username, email, password_hash),
            )
            user_id = cursor.lastrowid
    except INTEGRITY_ERRORS:
        return jsonify({"error": "An account with that username or email already exists."}), 409

    session.clear()
    session.permanent = True
    session["user_id"] = user_id
    return jsonify({"user": {"id": user_id, "username": username, "email": email}}), 201


@app.post("/api/auth/login")
def login():
    payload = valid_json_object()
    if payload is None:
        return jsonify({"error": "Request body must be a JSON object."}), 400

    identifier = payload.get("identifier")
    password = payload.get("password")
    if not isinstance(identifier, str) or not identifier.strip():
        return jsonify({"error": "Enter your username or email address."}), 400
    if not isinstance(password, str) or not password:
        return jsonify({"error": "Enter your password."}), 400

    identifier = identifier.strip()
    with database_connection() as connection:
        user = connection.execute(
            """
            SELECT id, username, email, password_hash
            FROM users
            WHERE username = ? OR email = ?
            """,
            (identifier, identifier.lower()),
        ).fetchone()
    if user is None or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "The username/email or password is incorrect."}), 401

    session.clear()
    session.permanent = True
    session["user_id"] = user["id"]
    return jsonify(
        {"user": {"id": user["id"], "username": user["username"], "email": user["email"]}}
    )


@app.get("/api/auth/me")
@login_required
def current_user():
    with database_connection() as connection:
        user = connection.execute(
            "SELECT id, username, email FROM users WHERE id = ?",
            (session["user_id"],),
        ).fetchone()
    if user is None:
        session.clear()
        return jsonify({"error": "Please sign in to continue."}), 401
    return jsonify(
        {"user": {"id": user["id"], "username": user["username"], "email": user["email"]}}
    )


@app.post("/api/auth/logout")
@login_required
def logout():
    session.clear()
    return jsonify({"message": "You have been signed out."})


@app.get("/api/zones")
@login_required
def list_zones():
    with database_connection() as connection:
        rows = connection.execute(
            """
            SELECT id, name, location, lat, lon, active, radius, created_at
            FROM construction_zones
            ORDER BY created_at, name
            """
        ).fetchall()
    return jsonify({"zones": [serialize_zone(row) for row in rows]})


@app.post("/api/zones")
@login_required
def create_zone():
    payload = request.get_json()
    if not isinstance(payload, dict):
        return invalid_zone("Request body must be a JSON object.")

    name = payload.get("name")
    location = payload.get("location")
    if not isinstance(name, str) or not name.strip() or len(name.strip()) > 60:
        return invalid_zone("Zone name must contain between 1 and 60 characters.")
    if not isinstance(location, str) or not location.strip() or len(location.strip()) > 120:
        return invalid_zone("Location must contain between 1 and 120 characters.")

    lat = payload.get("lat")
    lon = payload.get("lon")
    if (
        isinstance(lat, bool)
        or not isinstance(lat, (int, float))
        or not -90 <= lat <= 90
        or not math.isfinite(lat)
    ):
        return invalid_zone("Latitude must be a number between -90 and 90.")
    if (
        isinstance(lon, bool)
        or not isinstance(lon, (int, float))
        or not -180 <= lon <= 180
        or not math.isfinite(lon)
    ):
        return invalid_zone("Longitude must be a number between -180 and 180.")

    active = payload.get("active", True)
    if not isinstance(active, bool):
        return invalid_zone("Active status must be true or false.")
    radius = payload.get("radius", 90)
    if (
        isinstance(radius, bool)
        or not isinstance(radius, (int, float))
        or not 25 <= radius <= 2000
        or not math.isfinite(radius)
    ):
        return invalid_zone("Restricted radius must be between 25 and 2000 metres.")

    zone_id = str(uuid.uuid4())
    with database_connection() as connection:
        connection.execute(
            """
            INSERT INTO construction_zones
                (id, name, location, lat, lon, active, radius)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                zone_id,
                name.strip(),
                location.strip(),
                lat,
                lon,
                int(active),
                radius,
            ),
        )
        row = connection.execute(
            """
            SELECT id, name, location, lat, lon, active, radius, created_at
            FROM construction_zones WHERE id = ?
            """,
            (zone_id,),
        ).fetchone()
    return jsonify({"zone": serialize_zone(row)}), 201


@app.patch("/api/zones/<zone_id>")
@login_required
def update_zone(zone_id):
    payload = request.get_json()
    if not isinstance(payload, dict) or "active" not in payload:
        return invalid_zone("Provide an active status of true or false.")
    if not isinstance(payload["active"], bool):
        return invalid_zone("Active status must be true or false.")

    with database_connection() as connection:
        cursor = connection.execute(
            "UPDATE construction_zones SET active = ? WHERE id = ?",
            (int(payload["active"]), zone_id),
        )
        if cursor.rowcount == 0:
            return jsonify({"error": "Construction zone not found."}), 404
        row = connection.execute(
            """
            SELECT id, name, location, lat, lon, active, radius, created_at
            FROM construction_zones WHERE id = ?
            """,
            (zone_id,),
        ).fetchone()
    return jsonify({"zone": serialize_zone(row)})


@app.delete("/api/zones/<zone_id>")
@login_required
def delete_zone(zone_id):
    with database_connection() as connection:
        cursor = connection.execute(
            "DELETE FROM construction_zones WHERE id = ?", (zone_id,)
        )
        if cursor.rowcount == 0:
            return jsonify({"error": "Construction zone not found."}), 404
    return jsonify({"message": "Construction zone removed."})


initialize_database()


if __name__ == "__main__":
    app.run(
        host=os.environ.get("FLASK_HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "5000")),
        debug=False,
    )
