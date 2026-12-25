"use strict";

    const DEMO_CENTER = [28.6275, 77.2215];
    const DEMO_PLACES = {
      "connaught place": { name: "Connaught Place", lat: 28.6315, lon: 77.2167 },
      "india gate": { name: "India Gate", lat: 28.6129, lon: 77.2295 },
      "new delhi railway station": { name: "New Delhi Railway Station", lat: 28.6430, lon: 77.2197 },
      "jantar mantar": { name: "Jantar Mantar", lat: 28.6271, lon: 77.2166 },
      "lodhi garden": { name: "Lodhi Garden", lat: 28.5933, lon: 77.2190 },
      "rashtrapati bhavan": { name: "Rashtrapati Bhavan", lat: 28.6143, lon: 77.1994 }
    };

    const byId = (id) => document.getElementById(id);
    const toastRegion = byId("toast-region");
    let zones = [];
    let zonesLoaded = false;
    let map;
    let zonesLayer;
    let routeLayer;
    let endpointsLayer;
    let currentLocationMarker;
    let routeCount = 0;
    let geocodeQueue = Promise.resolve();
    let lastGeocodeAt = 0;

    function notify(message, kind) {
      const toast = document.createElement("div");
      toast.className = `toast${kind === "error" ? " error" : kind === "info" ? " info" : ""}`;
      toast.textContent = message;
      toastRegion.appendChild(toast);
      window.setTimeout(() => toast.remove(), 4500);
    }

    function setBackendStatus(connected) {
      const status = document.querySelector(".live-pill");
      status.classList.toggle("offline", !connected);
      status.lastChild.textContent = connected ? " Backend connected" : " Backend unavailable";
    }

    async function apiRequest(path, options) {
      let response;
      try {
        response = await fetch(path, options);
      } catch (error) {
        setBackendStatus(false);
        throw new Error("Could not reach the backend. Start the Flask server and try again.");
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        setBackendStatus(false);
        throw new Error("The backend did not return JSON. Check that the Flask server is running.");
      }
      setBackendStatus(true);
      if (response.status === 401) {
        window.location.replace("/login");
        throw new Error("Your session has ended. Please sign in again.");
      }
      if (!response.ok) throw new Error(payload.error || `The backend request failed (${response.status}).`);
      return payload;
    }

    async function loadCurrentUser() {
      const response = await apiRequest("/api/auth/me");
      if (!response.user || typeof response.user.username !== "string") {
        throw new Error("The backend returned invalid account information.");
      }
      byId("user-name").textContent = response.user.username;
      byId("user-avatar").textContent = response.user.username.slice(0, 2).toUpperCase();
    }

    async function loadZones() {
      zonesLoaded = false;
      const response = await apiRequest("/api/zones");
      if (!Array.isArray(response.zones)) throw new Error("The backend returned invalid construction zone data.");
      zones = response.zones;
      zonesLoaded = true;
      redrawZones();
      renderZoneList();
      updateStatistics();
    }

    function createMarkerIcon(kind) {
      return L.divIcon({
        className: `custom-marker ${kind}`,
        html: "<span></span>",
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });
    }

    function initializeMap() {
      if (!window.L) {
        byId("map").innerHTML = '<div style="padding:24px;color:#566477;font-size:13px">The map library could not load. Check your internet connection and reload this page.</div>';
        byId("map").setAttribute("role", "alert");
        document.querySelector(".map-status").textContent = "Map unavailable";
        notify("The map library could not load. Check your internet connection.", "error");
        return;
      }
      map = L.map("map", { scrollWheelZoom: false }).setView(DEMO_CENTER, 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>'
      }).addTo(map);
      zonesLayer = L.layerGroup().addTo(map);
      routeLayer = L.layerGroup().addTo(map);
      endpointsLayer = L.layerGroup().addTo(map);
      currentLocationMarker = L.marker(DEMO_CENTER, { icon: createMarkerIcon("current"), title: "Demo current location" })
        .bindTooltip("Demo current location").addTo(map);
      renderZoneList();
      updateStatistics();
      window.setTimeout(() => map.invalidateSize(), 120);
      Promise.all([loadZones(), loadCurrentUser()])
        .then(() => findRoute({ quiet: true }))
        .catch((error) => {
          console.error("Could not initialize the dashboard:", error);
          notify(error.message, "error");
        });
    }

    function redrawZones() {
      if (!zonesLayer) return;
      zonesLayer.clearLayers();
      zones.forEach((zone) => {
        const circle = L.circle([zone.lat, zone.lon], {
          radius: zone.radius,
          color: zone.active ? "#e45454" : "#8995a5",
          fillColor: zone.active ? "#e45454" : "#8995a5",
          fillOpacity: zone.active ? 0.2 : 0.1,
          opacity: zone.active ? 0.9 : 0.65,
          weight: 2,
          dashArray: zone.active ? null : "5 5"
        });
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = zone.name;
        const detail = document.createElement("div");
        detail.textContent = `${zone.location} · ${zone.active ? "Active restriction" : "Inactive"}`;
        popup.append(title, detail);
        circle.bindPopup(popup).addTo(zonesLayer);
      });
      byId("map-zone-count").textContent = String(zones.length);
    }

    function renderZoneList() {
      const list = byId("zone-list");
      list.replaceChildren();
      if (zones.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-zones";
        empty.textContent = "No construction zones yet. Add a zone below to mark a restricted area.";
        list.appendChild(empty);
      }
      zones.forEach((zone) => {
        const row = document.createElement("div");
        row.className = "zone-row";
        const detail = document.createElement("div");
        const nameLine = document.createElement("div");
        nameLine.className = "zone-name-line";
        const name = document.createElement("span");
        name.className = "zone-name";
        name.textContent = zone.name;
        const status = document.createElement("span");
        status.className = `status-pill ${zone.active ? "active" : "inactive"}`;
        status.textContent = zone.active ? "Active" : "Inactive";
        nameLine.append(name, status);
        const location = document.createElement("div");
        location.className = "zone-location";
        location.textContent = `${zone.location} · ${zone.radius} m restricted radius`;
        detail.append(nameLine, location);
        const actions = document.createElement("div");
        actions.className = "zone-actions";
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "text-button";
        toggle.textContent = zone.active ? "Deactivate" : "Activate";
        toggle.setAttribute("aria-label", `${zone.active ? "Deactivate" : "Activate"} ${zone.name}`);
        toggle.addEventListener("click", async () => {
          const active = !zone.active;
          toggle.disabled = true;
          zonesLoaded = false;
          clearRoute();
          try {
            const response = await apiRequest(`/api/zones/${encodeURIComponent(zone.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ active })
            });
            zones = zones.map((item) => item.id === zone.id ? response.zone : item);
            zonesLoaded = true;
            renderZoneState();
            notify(`${zone.name} is now ${active ? "active" : "inactive"}.`);
          } catch (error) {
            console.error("Could not update construction zone:", error);
            notify(`${error.message} Reload to sync construction zones before planning.`, "error");
            toggle.disabled = false;
          }
        });
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "text-button remove";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${zone.name}`);
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          zonesLoaded = false;
          clearRoute();
          try {
            await apiRequest(`/api/zones/${encodeURIComponent(zone.id)}`, { method: "DELETE" });
            zones = zones.filter((item) => item.id !== zone.id);
            zonesLoaded = true;
            renderZoneState();
            notify(`${zone.name} was removed.`);
          } catch (error) {
            console.error("Could not remove construction zone:", error);
            notify(`${error.message} Reload to sync construction zones before planning.`, "error");
            remove.disabled = false;
          }
        });
        actions.append(toggle, remove);
        row.append(detail, actions);
        list.appendChild(row);
      });
      byId("zone-count-badge").textContent = `${zones.length} ${zones.length === 1 ? "zone" : "zones"}`;
    }

    function updateStatistics() {
      const activeCount = zones.filter((zone) => zone.active).length;
      byId("stat-total").textContent = String(zones.length);
      byId("stat-active").textContent = String(activeCount);
      byId("stat-routes").textContent = String(routeCount);
      byId("stat-routes-detail").textContent = routeCount === 1 ? "Safe route displayed on map" : "Find a route to get started";
      byId("warning-count").textContent = activeCount === 0 ? "No active zone warnings" : `${activeCount} active ${activeCount === 1 ? "zone" : "zones"} to avoid`;
    }

    function renderZoneState() {
      redrawZones();
      renderZoneList();
      updateStatistics();
      if (routeLayer) clearRoute();
    }

    async function resolvePlace(query) {
      const normalized = query.trim().toLowerCase();
      const knownPlace = DEMO_PLACES[normalized];
      if (knownPlace) return knownPlace;
      const coordinates = query.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
      if (coordinates) {
        const lat = Number(coordinates[1]);
        const lon = Number(coordinates[2]);
        if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) return { name: query, lat, lon };
        throw new Error("Coordinates must be within latitude -90 to 90 and longitude -180 to 180.");
      }
      const request = geocodeQueue.then(async () => {
        const wait = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
        if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
        lastGeocodeAt = Date.now();
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`, {
          headers: { "Accept": "application/json" }
        });
        if (!response.ok) throw new Error(`Place search failed with status ${response.status}.`);
        const results = await response.json();
        if (results.length === 0) throw new Error(`No location found for "${query}" in India. Try a nearby street or well-known place.`);
        const lat = Number(results[0].lat);
        const lon = Number(results[0].lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error(`The location search returned invalid coordinates for "${query}".`);
        return { name: query, lat, lon };
      });
      geocodeQueue = request.then(() => undefined, () => undefined);
      return request;
    }

    function toLocalMeters(point, origin) {
      const latitudeScale = 111320;
      const longitudeScale = 111320 * Math.cos(origin.lat * Math.PI / 180);
      return {
        x: (point.lon - origin.lon) * longitudeScale,
        y: (point.lat - origin.lat) * latitudeScale
      };
    }

    function fromLocalMeters(point, origin) {
      const latitudeScale = 111320;
      const longitudeScale = 111320 * Math.cos(origin.lat * Math.PI / 180);
      return {
        lat: origin.lat + point.y / latitudeScale,
        lon: origin.lon + point.x / longitudeScale
      };
    }

    function segmentDistance(point, first, second) {
      const dx = second.x - first.x;
      const dy = second.y - first.y;
      const lengthSquared = dx * dx + dy * dy;
      if (lengthSquared === 0) return Math.hypot(point.x - first.x, point.y - first.y);
      const projection = Math.max(0, Math.min(1, ((point.x - first.x) * dx + (point.y - first.y) * dy) / lengthSquared));
      return Math.hypot(point.x - (first.x + projection * dx), point.y - (first.y + projection * dy));
    }

    function buildSafeRoute(start, end) {
      const origin = { lat: (start.lat + end.lat) / 2, lon: (start.lon + end.lon) / 2 };
      const obstacles = zones.filter((zone) => zone.active).map((zone) => ({
        ...toLocalMeters({ lat: zone.lat, lon: zone.lon }, origin),
        radius: zone.radius
      }));
      const startPoint = toLocalMeters(start, origin);
      const endPoint = toLocalMeters(end, origin);
      if (Math.hypot(startPoint.x - endPoint.x, startPoint.y - endPoint.y) < 1) {
        throw new Error("Choose different starting and destination locations.");
      }
      for (const obstacle of obstacles) {
        if (Math.hypot(startPoint.x - obstacle.x, startPoint.y - obstacle.y) <= obstacle.radius + 4) {
          throw new Error(`Starting point is inside an active construction zone (${obstacle.radius} m restricted radius). Choose a different starting point.`);
        }
        if (Math.hypot(endPoint.x - obstacle.x, endPoint.y - obstacle.y) <= obstacle.radius + 4) {
          throw new Error(`Destination is inside an active construction zone (${obstacle.radius} m restricted radius). Choose a different destination.`);
        }
      }

      const nodes = [startPoint, endPoint];
      obstacles.forEach((obstacle) => {
        const routeRadius = obstacle.radius + 22;
        for (let index = 0; index < 32; index += 1) {
          const angle = (index / 32) * Math.PI * 2;
          nodes.push({
            x: obstacle.x + Math.cos(angle) * routeRadius,
            y: obstacle.y + Math.sin(angle) * routeRadius
          });
        }
      });

      const distances = Array(nodes.length).fill(Infinity);
      const previous = Array(nodes.length).fill(-1);
      const visited = Array(nodes.length).fill(false);
      distances[0] = 0;
      for (let step = 0; step < nodes.length; step += 1) {
        let current = -1;
        for (let index = 0; index < nodes.length; index += 1) {
          if (!visited[index] && (current === -1 || distances[index] < distances[current])) current = index;
        }
        if (current === -1 || !Number.isFinite(distances[current])) break;
        if (current === 1) break;
        visited[current] = true;
        for (let next = 0; next < nodes.length; next += 1) {
          if (next === current || visited[next]) continue;
          const blocked = obstacles.some((obstacle) =>
            segmentDistance(obstacle, nodes[current], nodes[next]) < obstacle.radius + 3
          );
          if (blocked) continue;
          const distance = Math.hypot(nodes[current].x - nodes[next].x, nodes[current].y - nodes[next].y);
          if (distances[current] + distance < distances[next]) {
            distances[next] = distances[current] + distance;
            previous[next] = current;
          }
        }
      }
      if (!Number.isFinite(distances[1])) throw new Error("A safe route could not be found around the active zones. Try different locations or update a zone.");
      const route = [];
      for (let cursor = 1; cursor !== -1; cursor = previous[cursor]) route.push(nodes[cursor]);
      route.reverse();
      return {
        points: route.map((point) => fromLocalMeters(point, origin)),
        distance: distances[1]
      };
    }

    function clearRoute() {
      if (routeLayer) routeLayer.clearLayers();
      if (endpointsLayer) endpointsLayer.clearLayers();
      if (routeResultVisible()) byId("route-result").classList.remove("visible");
      routeCount = 0;
      updateStatistics();
    }

    function routeResultVisible() {
      return byId("route-result").classList.contains("visible");
    }

    function setCurrentLocation(point, label) {
      if (!map) return;
      currentLocationMarker.setLatLng([point.lat, point.lon]).bindTooltip(label);
      map.setView([point.lat, point.lon], Math.max(map.getZoom(), 15));
    }

    function formatDistance(meters) {
      return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
    }

    async function findRoute(options) {
      const settings = options || {};
      if (!map) {
        if (!settings.quiet) notify("The map is unavailable. Reload when you have an internet connection.", "error");
        return;
      }
      if (!zonesLoaded) {
        if (!settings.quiet) notify("Construction zones have not loaded from the backend. Check the connection before planning.", "error");
        return;
      }
      const button = byId("find-route-button");
      const originalContent = button.innerHTML;
      if (!settings.quiet) {
        button.disabled = true;
        button.innerHTML = '<span class="route-spinner" aria-hidden="true"></span>Finding route…';
      }
      try {
        const [start, end] = await Promise.all([
          resolvePlace(byId("start-input").value),
          resolvePlace(byId("end-input").value)
        ]);
        const route = buildSafeRoute(start, end);
        routeLayer.clearLayers();
        endpointsLayer.clearLayers();
        const latLngs = route.points.map((point) => [point.lat, point.lon]);
        L.polyline(latLngs, { color: "#168b66", weight: 7, opacity: 0.18, lineCap: "round", lineJoin: "round" }).addTo(routeLayer);
        L.polyline(latLngs, { color: "#1ba77a", weight: 4, opacity: 0.98, lineCap: "round", lineJoin: "round" }).addTo(routeLayer);
        L.marker([start.lat, start.lon], { icon: createMarkerIcon("start"), title: `Start: ${start.name}` })
          .bindTooltip(`Start · ${start.name}`).addTo(endpointsLayer);
        L.marker([end.lat, end.lon], { icon: createMarkerIcon("end"), title: `Destination: ${end.name}` })
          .bindTooltip(`Destination · ${end.name}`).addTo(endpointsLayer);
        setCurrentLocation(start, `Current location · ${start.name}`);
        const walkingMinutes = Math.max(1, Math.round(route.distance / 80));
        byId("route-distance").textContent = formatDistance(route.distance);
        byId("route-time").textContent = `${walkingMinutes} min`;
        byId("route-result").classList.add("visible");
        routeCount = 1;
        updateStatistics();
        map.fitBounds(L.latLngBounds(latLngs).pad(0.2), { maxZoom: 17, animate: true });
        if (!settings.quiet) notify("A simulated safe detour is displayed. Active construction zones are avoided.");
      } catch (error) {
        clearRoute();
        console.error("Could not find a safe route:", error);
        notify(error instanceof Error ? error.message : "Could not find a safe route. Please try again.", "error");
      } finally {
        if (!settings.quiet) {
          button.disabled = false;
          button.innerHTML = originalContent;
        }
      }
    }

    byId("route-form").addEventListener("submit", (event) => {
      event.preventDefault();
      findRoute();
    });

    byId("clear-route-button").addEventListener("click", () => {
      clearRoute();
      notify("Route cleared from the map.", "info");
    });

    byId("logout-button").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await apiRequest("/api/auth/logout", { method: "POST" });
        window.location.assign("/login");
      } catch (error) {
        console.error("Could not sign out:", error);
        notify(error.message, "error");
        button.disabled = false;
      }
    });

    byId("locate-button").addEventListener("click", () => {
      if (!navigator.geolocation) {
        notify("Location access is not available in this browser.", "error");
        return;
      }
      navigator.geolocation.getCurrentPosition((position) => {
        const point = { lat: position.coords.latitude, lon: position.coords.longitude };
        byId("start-input").value = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;
        setCurrentLocation(point, "Your current location");
        notify("Current location added as your starting point.");
      }, (error) => {
        const messages = {
          1: "Location permission was denied. You can enter a starting place instead.",
          2: "Your current location could not be determined.",
          3: "Location request timed out. Please try again."
        };
        notify(messages[error.code] || "Could not access your current location.", "error");
      }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });

    byId("zone-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = byId("zone-name").value.trim();
      const location = byId("zone-location").value.trim();
      if (!name || !location) {
        notify("Enter both a zone name and location.", "error");
        return;
      }
      const button = byId("add-zone-button");
      button.disabled = true;
      button.textContent = "Locating…";
      try {
        const point = await resolvePlace(location);
        zonesLoaded = false;
        clearRoute();
        const response = await apiRequest("/api/zones", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            location: point.name,
            lat: point.lat,
            lon: point.lon,
            active: byId("zone-status").value === "active",
            radius: 90
          })
        });
        zones.push(response.zone);
        zonesLoaded = true;
        renderZoneState();
        byId("zone-form").reset();
        if (map) map.setView([point.lat, point.lon], 16);
        notify(`${name} was added to the map.`);
      } catch (error) {
        console.error("Could not add construction zone:", error);
        const message = error instanceof Error ? error.message : "Could not locate this construction zone.";
        notify(`${message} Reload to sync construction zones before planning.`, "error");
      } finally {
        button.disabled = false;
        button.textContent = "Add zone";
      }
    });

    document.querySelectorAll(".nav-link").forEach((link) => {
      link.addEventListener("click", () => {
        document.querySelectorAll(".nav-link").forEach((item) => {
          item.classList.remove("active");
          item.removeAttribute("aria-current");
        });
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
      });
    });

    initializeMap();
