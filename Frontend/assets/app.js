"use strict";

    const BHOPAL_CENTER = [23.2599, 77.4126];
    const INDIA_BOUNDS = [[6.5, 68.1], [37.2, 97.5]];
    const WALKING_ROUTER_URL = "https://routing.openstreetmap.de/routed-foot/route/v1/driving";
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
    let pendingZoneMarker;
    let routeCount = 0;
    let routeSearch;
    let geocodeQueue = Promise.resolve();
    let lastGeocodeAt = 0;
    let mapSelectionMode = null;
    const placeSuggestionCache = new Map();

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
        if (options?.signal?.aborted) throw error;
        setBackendStatus(false);
        throw new Error("Could not reach the backend. Start the Flask server and try again.");
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        if (options?.signal?.aborted) throw error;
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

    async function loadZones(signal) {
      const response = await apiRequest("/api/zones", { cache: "no-store", signal });
      if (signal?.aborted) return;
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

    function createDirectionIcon(angle) {
      return L.divIcon({
        className: "route-direction-icon",
        html: `<span class="route-direction-arrow" style="transform:rotate(${angle.toFixed(1)}deg)" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="#168b66" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="m8 5 7 7-7 7"/></svg></span>`,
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
      map = L.map("map", { scrollWheelZoom: true }).setView(BHOPAL_CENTER, 12);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>'
      }).addTo(map);
      map.setMaxBounds(INDIA_BOUNDS);
      map.on("click", handleMapSelection);
      zonesLayer = L.layerGroup().addTo(map);
      routeLayer = L.layerGroup().addTo(map);
      endpointsLayer = L.layerGroup().addTo(map);
      currentLocationMarker = L.marker(BHOPAL_CENTER, { icon: createMarkerIcon("current"), title: "Map selection point" });
      renderZoneList();
      updateStatistics();
      window.setTimeout(() => map.invalidateSize(), 120);
      Promise.all([loadZones(), loadCurrentUser()])
        .catch((error) => {
          console.error("Could not initialize the dashboard:", error);
          notify(error.message, "error");
        });
    }

    function redrawZones() {
      if (!zonesLayer) return;
      zonesLayer.clearLayers();
      zones.forEach((zone) => {
        const active = zone.active && zone.source !== "demo";
        const circle = L.circle([zone.lat, zone.lon], {
          radius: zone.radius,
          color: active ? "#e45454" : "#8995a5",
          fillColor: active ? "#e45454" : "#8995a5",
          fillOpacity: active ? 0.2 : 0.1,
          opacity: active ? 0.9 : 0.65,
          weight: 2,
          dashArray: active ? null : "5 5"
        });
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = zone.name;
        const detail = document.createElement("div");
        const status = zone.source === "demo" ? "Demo zone" : active ? "Active restriction" : "Inactive";
        detail.textContent = `${zone.location} · ${status}`;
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
        const isDemo = zone.source === "demo";
        status.className = `status-pill ${zone.active && !isDemo ? "active" : "inactive"}`;
        status.textContent = isDemo ? "Demo" : zone.active ? "Active" : "Inactive";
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
        if (!isDemo) actions.append(toggle);
        actions.append(remove);
        row.append(detail, actions);
        list.appendChild(row);
      });
      byId("zone-count-badge").textContent = `${zones.length} ${zones.length === 1 ? "zone" : "zones"}`;
    }

    function updateStatistics() {
      const activeCount = zones.filter((zone) => zone.active && zone.source !== "demo").length;
      byId("stat-total").textContent = String(zones.length);
      byId("stat-active").textContent = String(activeCount);
      byId("stat-routes").textContent = String(routeCount);
      byId("stat-routes-detail").textContent = routeCount === 1 ? "Walking route displayed on map" : "Find a route to get started";
    }

    function renderZoneState() {
      redrawZones();
      renderZoneList();
      updateStatistics();
      if (routeLayer) clearRoute();
    }

    function isIndianPinCode(query) {
      return /^\d{6}$/.test(query.replace(/\s+/g, ""));
    }

    function getNominatimSearchUrl(query) {
      const parameters = new URLSearchParams({ format: "jsonv2", limit: "1" });
      if (isIndianPinCode(query)) {
        parameters.set("postalcode", query.replace(/\s+/g, ""));
        parameters.set("country", "India");
      } else {
        parameters.set("countrycodes", "in");
        parameters.set("q", query);
      }
      return `https://nominatim.openstreetmap.org/search?${parameters.toString()}`;
    }

    function searchNominatim(query) {
      const request = geocodeQueue.then(async () => {
        const wait = Math.max(0, 1100 - (Date.now() - lastGeocodeAt));
        if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
        lastGeocodeAt = Date.now();
        const response = await fetch(getNominatimSearchUrl(query), {
          headers: { "Accept": "application/json" }
        });
        if (!response.ok) throw new Error(`Place search failed with status ${response.status}.`);
        const results = await response.json();
        if (!Array.isArray(results)) throw new Error("The location search returned invalid results.");
        return results;
      });
      geocodeQueue = request.then(() => undefined, () => undefined);
      return request;
    }

    async function fetchPlaceSuggestions(query, signal) {
      const parameters = new URLSearchParams({
        q: isIndianPinCode(query) ? query.replace(/\s+/g, "") : query,
        limit: "6",
        lang: "en",
        countrycode: "in"
      });
      const response = await fetch(`https://photon.komoot.io/api/?${parameters.toString()}`, {
        headers: { "Accept": "application/json" },
        signal
      });
      if (!response.ok) throw new Error(`Location suggestions failed with status ${response.status}.`);
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw new Error("The location suggestion service returned invalid data.");
      }
      if (!result || !Array.isArray(result.features)) {
        throw new Error("The location suggestion service returned invalid data.");
      }
      const places = [];
      result.features.forEach((feature) => {
        if (!feature || !feature.properties) return;
        const properties = feature.properties;
        const coordinates = feature.geometry && feature.geometry.coordinates;
        if (!Array.isArray(coordinates) || coordinates.length < 2) return;
        const lon = Number(coordinates[0]);
        const lat = Number(coordinates[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
          lat < INDIA_BOUNDS[0][0] || lat > INDIA_BOUNDS[1][0] ||
          lon < INDIA_BOUNDS[0][1] || lon > INDIA_BOUNDS[1][1]) return;
        const labelParts = [properties.name || properties.city || properties.postcode, properties.city, properties.state, properties.postcode]
          .filter((part, index, all) => typeof part === "string" && part.trim() && all.indexOf(part) === index);
        if (labelParts.length === 0) return;
        places.push({ name: labelParts.join(", "), lat, lon });
      });
      return places;
    }

    function attachPlaceSuggestions(input, hintId) {
      const suggestions = byId(input.getAttribute("list"));
      const hint = byId(hintId);
      const defaultHint = input.id === "zone-location"
        ? "Search by Indian city or PIN code."
        : "Type an Indian city or six-digit PIN code to see matching locations.";
      const showSuggestions = (places) => {
        suggestions.replaceChildren();
        places.forEach((place) => {
          const option = document.createElement("option");
          option.value = place.name;
          suggestions.appendChild(option);
        });
      };
      let timer;
      let controller;
      input.addEventListener("input", () => {
        window.clearTimeout(timer);
        if (controller) controller.abort();
        const query = input.value.trim();
        const normalized = query.toLowerCase();
        suggestions.replaceChildren();
        if (!query) {
          hint.textContent = defaultHint;
          return;
        }
        if (placeSuggestionCache.has(normalized)) {
          const places = placeSuggestionCache.get(normalized);
          showSuggestions(places);
          hint.textContent = places.length
            ? "Location found. Choose a suggestion or enter another city or PIN code."
            : "No matching locations found. Check the spelling or pick a point on the map.";
          return;
        }
        if (query.length < 2 || /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/.test(query)) {
          hint.textContent = "Enter a city name or six-digit PIN code, or select a point on the map.";
          return;
        }
        hint.textContent = "Searching locations across India…";
        timer = window.setTimeout(async () => {
          controller = new AbortController();
          try {
            const places = await fetchPlaceSuggestions(query, controller.signal);
            if (input.value.trim().toLowerCase() !== normalized) return;
            placeSuggestionCache.set(normalized, places);
            places.forEach((place) => placeSuggestionCache.set(place.name.toLowerCase(), [place]));
            showSuggestions(places);
            if (document.activeElement === input) {
              hint.textContent = places.length
                ? `${places.length} matching locations. Choose a suggestion or keep typing.`
                : "No matching locations found. Check the spelling or pick a point on the map.";
            }
          } catch (error) {
            if (error && error.name === "AbortError") return;
            console.error("Could not load location suggestions:", error);
            if (input.value.trim().toLowerCase() === normalized && document.activeElement === input) {
              hint.textContent = "Suggestions are unavailable. You can still enter a city or PIN code and search.";
            }
          }
        }, 350);
      });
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
      const cachedSuggestions = placeSuggestionCache.get(normalized);
      if (cachedSuggestions && cachedSuggestions.length > 0) {
        return { ...cachedSuggestions[0], name: query.trim() };
      }
      const results = await searchNominatim(query);
      if (results.length === 0) throw new Error(`No location found for "${query}" in India. Try a city name or six-digit PIN code.`);
      const lat = Number(results[0].lat);
      const lon = Number(results[0].lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error(`The location search returned invalid coordinates for "${query}".`);
      return { name: query, lat, lon };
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

    function buildSafeRoute(startPoint, endPoint, obstacles) {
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
      if (!Number.isFinite(distances[1])) return [];
      const route = [];
      for (let cursor = 1; cursor !== -1; cursor = previous[cursor]) route.push(nodes[cursor]);
      return route.reverse();
    }

    function simplifySafeRoute(points, obstacles) {
      const simplified = [points[0]];
      let current = 0;
      while (current < points.length - 1) {
        let next = points.length - 1;
        while (next > current + 1 && obstacles.some((obstacle) =>
          segmentDistance(obstacle, points[current], points[next]) < obstacle.radius + 3
        )) {
          next -= 1;
        }
        simplified.push(points[next]);
        current = next;
      }
      return simplified;
    }

    async function getWalkingRoute(waypoints, signal) {
      const coordinates = waypoints.map((point) => `${point.lon},${point.lat}`).join(";");
      let response;
      try {
        response = await fetch(`${WALKING_ROUTER_URL}/${coordinates}?overview=full&geometries=geojson&steps=false`, {
          headers: { "Accept": "application/json" },
          signal
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error("Could not reach the OpenStreetMap walking router. Check your internet connection and try again.");
      }
      let result;
      try {
        result = await response.json();
      } catch (error) {
        throw new Error("The OpenStreetMap walking router returned invalid data.");
      }
      if (result && ["NoRoute", "NoSegment"].includes(result.code)) return null;
      if (!response.ok) throw new Error(`The OpenStreetMap walking router failed (${response.status}).`);
      const route = result && Array.isArray(result.routes) ? result.routes[0] : null;
      if (!result || result.code !== "Ok" || !route || !route.geometry || !Array.isArray(route.geometry.coordinates)) {
        throw new Error("No walkable road route was found between these locations. Try different points.");
      }
      if (route.geometry.coordinates.some((coordinate) => !Array.isArray(coordinate) || coordinate.length < 2)) {
        throw new Error("The OpenStreetMap walking router returned an invalid route.");
      }
      const points = route.geometry.coordinates.map((coordinate) => ({
        lat: Number(coordinate[1]),
        lon: Number(coordinate[0])
      }));
      if (points.length < 2 || points.some((point) =>
        !Number.isFinite(point.lat) || !Number.isFinite(point.lon)
      ) || !Number.isFinite(route.distance) || route.distance <= 0) {
        throw new Error("The OpenStreetMap walking router returned an invalid route.");
      }
      return { points, distance: route.distance };
    }

    function routeConflicts(points, origin, obstacles) {
      const localPoints = points.map((point) => toLocalMeters(point, origin));
      const segments = localPoints.slice(1).map((point, index) => [localPoints[index], point]);
      const conflicts = [];
      for (const obstacle of obstacles) {
        const index = segments.findIndex(([first, second]) =>
          segmentDistance(obstacle, first, second) < obstacle.radius + 3
        );
        if (index !== -1) conflicts.push({ obstacle, index, segment: segments[index] });
      }
      return conflicts.sort((first, second) => first.index - second.index);
    }

    async function planWalkingRoute(start, end, signal) {
      const origin = { lat: (start.lat + end.lat) / 2, lon: (start.lon + end.lon) / 2 };
      const obstacles = zones.filter((zone) => zone.active && zone.source !== "demo").map((zone) => ({
        ...toLocalMeters(zone, origin),
        radius: zone.radius,
        name: zone.name
      }));
      const startPoint = toLocalMeters(start, origin);
      const endPoint = toLocalMeters(end, origin);
      if (Math.hypot(startPoint.x - endPoint.x, startPoint.y - endPoint.y) < 1) {
        throw new Error("Choose different starting and destination locations.");
      }
      for (const [point, label] of [[startPoint, "Starting point"], [endPoint, "Destination"]]) {
        const conflict = obstacles.find((zone) => Math.hypot(point.x - zone.x, point.y - zone.y) <= zone.radius + 4);
        if (conflict) throw new Error(`${label} is inside "${conflict.name}". Choose a different point.`);
      }

      const originalRoute = await getWalkingRoute([start, end], signal);
      if (!originalRoute) throw new Error("No walkable route was found between these points.");
      const conflicts = routeConflicts(originalRoute.points, origin, obstacles);
      if (!conflicts.length) return { route: originalRoute, closureNames: [] };

      const closureNames = [...new Set(conflicts.map(({ obstacle }) => obstacle.name))];
      const plannedPath = buildSafeRoute(startPoint, endPoint, obstacles);
      const candidates = [];
      if (plannedPath.length > 2) {
        candidates.push(simplifySafeRoute(plannedPath, obstacles).map((point) => fromLocalMeters(point, origin)));
      }

      // The street route can hit a zone even when the straight line is clear.
      const { obstacle, segment: [first, second] } = conflicts[0];
      const angle = Math.atan2(second.y - first.y, second.x - first.x);
      for (const side of [-1, 1]) {
        const offset = side * (obstacle.radius + 22);
        const waypoint = {
          x: obstacle.x - Math.sin(angle) * offset,
          y: obstacle.y + Math.cos(angle) * offset
        };
        candidates.push([start, fromLocalMeters(waypoint, origin), end]);
      }

      for (const waypoints of candidates) {
        const detour = await getWalkingRoute(waypoints, signal);
        if (detour && !routeConflicts(detour.points, origin, obstacles).length) {
          return { route: detour, closureNames };
        }
      }
      throw new Error(`No detour found around ${closureNames.join(", ")}. Try different points.`);
    }

    function addRouteDirectionArrows(points) {
      const projected = points.map((point) => map.latLngToLayerPoint([point.lat, point.lon]));
      const segmentLengths = projected.slice(1).map((point, index) => point.distanceTo(projected[index]));
      const totalLength = segmentLengths.reduce((sum, length) => sum + length, 0);
      if (totalLength === 0) return;
      [0.25, 0.5, 0.75].forEach((fraction) => {
        let remaining = totalLength * fraction;
        for (let index = 0; index < segmentLengths.length; index += 1) {
          const length = segmentLengths[index];
          if (remaining <= length || index === segmentLengths.length - 1) {
            const startPoint = projected[index];
            const endPoint = projected[index + 1];
            const ratio = length === 0 ? 0 : Math.min(1, remaining / length);
            const location = L.point(
              startPoint.x + (endPoint.x - startPoint.x) * ratio,
              startPoint.y + (endPoint.y - startPoint.y) * ratio
            );
            const angle = Math.atan2(endPoint.y - startPoint.y, endPoint.x - startPoint.x) * 180 / Math.PI;
            L.marker(map.layerPointToLatLng(location), {
              icon: createDirectionIcon(angle),
              interactive: false,
              keyboard: false,
              zIndexOffset: 1000
            }).addTo(routeLayer);
            break;
          }
          remaining -= length;
        }
      });
    }

    function clearRoute() {
      if (routeSearch) routeSearch.abort();
      if (routeLayer) routeLayer.clearLayers();
      if (endpointsLayer) endpointsLayer.clearLayers();
      byId("route-result").classList.remove("visible");
      byId("route-check-status").textContent = "Find a route to check for known closures.";
      routeCount = 0;
      updateStatistics();
    }

    function updateMapSelectionButton() {
      const routeButton = byId("select-on-map-button");
      const zoneButton = byId("pick-zone-map-button");
      if (routeButton) {
        routeButton.textContent = mapSelectionMode === "route" ? "Cancel map selection" : "Select points on map";
        routeButton.setAttribute("aria-pressed", String(mapSelectionMode === "route"));
      }
      if (zoneButton) {
        zoneButton.textContent = mapSelectionMode === "zone" ? "Cancel map selection" : "Pick zone on map";
        zoneButton.setAttribute("aria-pressed", String(mapSelectionMode === "zone"));
      }
      const status = byId("map-selection-status");
      status.classList.toggle("active", Boolean(mapSelectionMode));
      status.textContent = mapSelectionMode === "route"
        ? byId("start-input").value.trim()
          ? "Starting point selected. Click the map again to choose a destination."
          : "Click the map to choose a starting point. Then click again for your destination."
        : mapSelectionMode === "zone"
          ? "Click the map to choose the construction zone location."
          : "Zoom or pan, then select locations directly on the map.";
      if (map) map.getContainer().classList.toggle("is-selecting", Boolean(mapSelectionMode));
    }

    function startMapSelection(mode) {
      mapSelectionMode = mapSelectionMode === mode ? null : mode;
      if (mapSelectionMode === "route") {
        byId("start-input").value = "";
        byId("end-input").value = "";
        clearRoute();
        notify("Map selection: click once for the starting point, then once for the destination.", "info");
      } else if (mapSelectionMode === "zone") {
        if (pendingZoneMarker) endpointsLayer.removeLayer(pendingZoneMarker);
        notify("Click the map to place the construction zone.", "info");
      } else {
        notify("Map selection cancelled.", "info");
      }
      updateMapSelectionButton();
    }

    function handleMapSelection(event) {
      if (!mapSelectionMode) return;
      const lat = event.latlng.lat;
      const lon = event.latlng.lng;
      const coordinates = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

      if (mapSelectionMode === "zone") {
        byId("zone-location").value = coordinates;
        if (pendingZoneMarker) endpointsLayer.removeLayer(pendingZoneMarker);
        pendingZoneMarker = L.marker([lat, lon], {
          icon: createMarkerIcon("current"),
          title: "Selected construction zone location"
        }).bindTooltip("Selected construction zone location").addTo(endpointsLayer);
        mapSelectionMode = null;
        updateMapSelectionButton();
        notify("Construction zone location selected. Enter the zone name and add it.");
        return;
      }

      if (!byId("start-input").value.trim()) {
        byId("start-input").value = coordinates;
        currentLocationMarker.setLatLng([lat, lon]).bindTooltip("Selected start point").addTo(map);
        updateMapSelectionButton();
        notify("Starting point selected. Now click the destination.");
      } else if (!byId("end-input").value.trim()) {
        byId("end-input").value = coordinates;
        mapSelectionMode = null;
        updateMapSelectionButton();
        notify("Destination selected.");
        findRoute();
      }
    }

    function setCurrentLocation(point, label) {
      if (!map) return;
      currentLocationMarker.setLatLng([point.lat, point.lon]).bindTooltip(label).addTo(map);
      map.setView([point.lat, point.lon], Math.max(map.getZoom(), 15));
    }

    function formatDistance(meters) {
      return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
    }

    async function findRoute() {
      if (routeSearch) return;
      if (!map) {
        notify("The map is unavailable. Reload when you have an internet connection.", "error");
        return;
      }
      if (!zonesLoaded) {
        notify("Construction zones have not loaded from the backend. Check the connection before planning.", "error");
        return;
      }
      clearRoute();
      routeSearch = new AbortController();
      const { signal } = routeSearch;
      const button = byId("find-route-button");
      const originalContent = button.innerHTML;
      button.disabled = true;
      button.innerHTML = '<span class="route-spinner" aria-hidden="true"></span>Finding route…';
      byId("route-check-status").textContent = "Checking the route for closures…";
      try {
        const [start, end] = await Promise.all([
          resolvePlace(byId("start-input").value),
          resolvePlace(byId("end-input").value),
          loadZones(signal)
        ]);
        if (signal.aborted) return;
        const { route, closureNames } = await planWalkingRoute(start, end, signal);
        if (signal.aborted) return;
        const latLngs = route.points.map((point) => [point.lat, point.lon]);
        L.polyline(latLngs, { color: "#168b66", weight: 7, opacity: 0.18, lineCap: "round", lineJoin: "round" }).addTo(routeLayer);
        L.polyline(latLngs, { color: "#1ba77a", weight: 4, opacity: 0.98, lineCap: "round", lineJoin: "round" }).addTo(routeLayer);
        L.marker([start.lat, start.lon], { icon: createMarkerIcon("start"), title: `Start: ${start.name}` })
          .bindTooltip(`Start · ${start.name}`).addTo(endpointsLayer);
        L.marker([end.lat, end.lon], { icon: createMarkerIcon("end"), title: `Destination: ${end.name}` })
          .bindTooltip(`Destination · ${end.name}`).addTo(endpointsLayer);
        setCurrentLocation(start, `Current location · ${start.name}`);
        const walkingMinutes = Math.max(1, Math.round(route.distance / 80));
        byId("route-result-title").textContent = closureNames.length ? "Detour found" : "Walking route found";
        byId("route-check-status").textContent = closureNames.length
          ? `Detour around ${closureNames.join(", ")}.`
          : "No known closures on this route.";
        byId("route-distance").textContent = formatDistance(route.distance);
        byId("route-time").textContent = `${walkingMinutes} min`;
        byId("route-result").classList.add("visible");
        routeCount = 1;
        updateStatistics();
        map.fitBounds(L.latLngBounds(latLngs).pad(0.2), { maxZoom: 17, animate: false });
        addRouteDirectionArrows(route.points);
      } catch (error) {
        if (signal.aborted) return;
        clearRoute();
        console.error("Could not find a safe route:", error);
        byId("route-check-status").textContent = error instanceof Error ? error.message : "Could not find a route. Please try again.";
      } finally {
        routeSearch = null;
        button.disabled = false;
        button.innerHTML = originalContent;
      }
    }

    byId("route-form").addEventListener("submit", (event) => {
      event.preventDefault();
      findRoute();
    });

    [
      [byId("start-input"), "place-search-hint"],
      [byId("end-input"), "place-search-hint"],
      [byId("zone-location"), "zone-place-search-hint"]
    ].forEach(([input, hintId]) => attachPlaceSuggestions(input, hintId));
    [byId("start-input"), byId("end-input")].forEach((input) => input.addEventListener("input", clearRoute));

    byId("clear-route-button").addEventListener("click", () => {
      clearRoute();
      notify("Route cleared from the map.", "info");
    });

    byId("select-on-map-button").addEventListener("click", () => {
      startMapSelection("route");
    });

    byId("pick-zone-map-button").addEventListener("click", () => {
      startMapSelection("zone");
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
        clearRoute();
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
        if (pendingZoneMarker) {
          endpointsLayer.removeLayer(pendingZoneMarker);
          pendingZoneMarker = null;
        }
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
