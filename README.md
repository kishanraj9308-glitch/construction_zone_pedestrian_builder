# Construction Zone Pedestrian Detour Builder

A pedestrian detour dashboard piloted in Bhopal, with a Flask API backed by SQLite or MySQL. The map opens in Bhopal. Walking routes follow OpenStreetMap paths and are checked against manually recorded active closures. Place search, routes, and manual zone entry are available across India.

## Run on Windows

Install Python 3.9 or newer, then double-click `run.bat`. It creates the virtual environment, installs Flask if needed, and starts the web server. Open [http://127.0.0.1:5000](http://127.0.0.1:5000) while the server is running. Stop it with `Ctrl+C`.

Or open PowerShell in the project folder and run:

```powershell
py -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r Backend\requirements.txt
.\.venv\Scripts\python.exe Backend\app.py
```

If `py` is unavailable, replace it in the first command with `python`.

Run the Flask command above to serve both the website and its API. Do not use `python -m http.server` or open the HTML file directly; those methods do not provide the login API.

The app initializes its SQLite database at `Database\detour_builder.sqlite3` and adds three labelled Bhopal sample zones on first run. These sample zones are for the map demonstration. Routing checks use manual closure records. Older databases update the built-in sample locations in place. The database file is ignored by Git. Set `DETOUR_DATABASE_PATH` to use a different database file, or `PORT` to choose another server port.

Open `/signup` to create an account. Signup signs you in automatically; later visits to the dashboard require signing in at `/login`. Passwords are hashed before storage, and zone endpoints require a signed-in session. For a stable session secret across server restarts, configure `FLASK_SECRET_KEY` in your environment before starting Flask. The development server generates a temporary secret if it is omitted. Set `SESSION_COOKIE_SECURE=true` when deploying behind HTTPS.

An internet connection is required for Leaflet, OpenStreetMap map tiles, place search, and pedestrian routing. To try the Bhopal pilot, enter **Bharat Bhavan** and **Bhopal Junction** as your route endpoints. Use "Pick zone on map" to place a manual closure at a specific location. You can also search by city or six-digit PIN code anywhere in India, select route points on the map, or allow browser location access to use your current location. Place suggestions use Photon, exact lookup uses Nominatim, and walking routes use the public OpenStreetMap foot router.

Run the API tests from the project folder after installing dependencies:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s Backend\tests
```

## Deploy on Railway

1. Push this repository to GitHub and create a Railway project from the repository.
2. In the service settings, set the start command to:

   ```text
   gunicorn --bind 0.0.0.0:$PORT Backend.app:app
   ```

   Railway installs the production dependencies from the root `requirements.txt`. Set the healthcheck path to `/api/health`.
3. Before the first deploy, add a MySQL database to the project. A Railway deployment without `MYSQL_URL` (or a mounted volume for SQLite) or without a secret key intentionally fails to start.
4. Add these service variables in Railway:

   - `FLASK_SECRET_KEY`: a private random value; generate one locally with `python -c "import secrets; print(secrets.token_hex(32))"`. Do not commit or share it.
   - `SESSION_COOKIE_SECURE`: `true`
   - `MYSQL_URL`: `${{MySQL.MYSQL_URL}}`
5. Generate a public domain in the service's networking settings after the deployment is healthy.

When `MYSQL_URL` is set the app stores its data in MySQL, otherwise in a local SQLite file. A new MySQL database starts with the Bhopal sample zones and no accounts. Existing SQLite data stays in its original database.

## Features

- India-wide city and PIN-code suggestions, with manual route and construction-zone selection on the map.
- Login and signup with hashed passwords and protected dashboard/API access.
- Add, activate, deactivate, and remove manually entered closures. The app reloads these records on each route search.
- Check the selected walking route against recorded closures, see which closure prompted a detour, and get route arrows, distance, and approximate walking time.
- Flask JSON endpoints: `GET /api/health`, `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET/POST /api/zones`, `PATCH /api/zones/<id>`, and `DELETE /api/zones/<id>`.
- ESP32 monitoring panel is explicitly simulation-only; no real device is connected.

The frontend assets are separate files in `Frontend\assets`. Map data © OpenStreetMap contributors.
