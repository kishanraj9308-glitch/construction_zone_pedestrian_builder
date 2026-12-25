# Construction Zone Pedestrian Detour Builder

A responsive pedestrian detour dashboard with a Flask API and SQLite database. The interactive demonstration map opens around New Delhi, India; its sample routes are simulated and avoid active construction zones.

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

The app initializes its SQLite database at `Database\detour_builder.sqlite3` and inserts the sample New Delhi zones on first run. The database file is ignored by Git. Set `DETOUR_DATABASE_PATH` to use a different database file, or `PORT` to choose another server port.

Open `/signup` to create an account. Signup signs you in automatically; later visits to the dashboard require signing in at `/login`. Passwords are hashed before storage, and zone endpoints require a signed-in session. For a stable session secret across server restarts, configure `FLASK_SECRET_KEY` in your environment before starting Flask. The development server generates a temporary secret if it is omitted. Set `SESSION_COOKIE_SECURE=true` when deploying behind HTTPS.

An internet connection is required for Leaflet and OpenStreetMap map tiles. The included New Delhi demo places work without geocoding; other locations are searched in India using OpenStreetMap's public Nominatim service. Allow location access in the browser to use the current-location button.

Run the API tests from the project folder after installing dependencies:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s Backend\tests
```

## Features

- New Delhi map with sample active and inactive construction zones.
- Login and signup with hashed passwords and protected dashboard/API access.
- Add, activate, deactivate, and remove zones; changes persist in SQLite.
- Find simulated walking detours around active restricted areas, with approximate distance and walking time.
- Flask JSON endpoints: `GET /api/health`, `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `GET/POST /api/zones`, `PATCH /api/zones/<id>`, and `DELETE /api/zones/<id>`.
- ESP32 monitoring panel is explicitly simulation-only; no real device is connected.

The frontend assets are separate files in `Frontend\assets`. Map data © OpenStreetMap contributors.
