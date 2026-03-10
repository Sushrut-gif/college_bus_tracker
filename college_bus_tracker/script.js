import { initializeLocalDatabase } from "./local-db.js";

let map;
let busMarker;
let routePolyline;
let stopMarker;
let geofenceCircle;
let routeStopsLayer;

// OSRM router and full route coordinates when available
let osrmRouter = null;
let routeCoordinates = [];
let lastRouteSummary = null;

// bus icon variable will be initialized when leaflet map is available
let busIcon = null;

const SOLAPUR_CENTER = [17.6599, 75.9064];
const SOLAPUR_BOUNDS = [
    [17.54, 75.77],
    [17.79, 76.04]
];

const GEOFENCE_RADIUS_METERS = 500;
const ETA_REFRESH_MS = 30000;

let appDb = null;
let busesRef = null;
let routesRef = null;
let busesListener = null;
let routesListener = null;
let selectedBusRef = null;
let selectedBusListener = null;

let busesCache = {};
let routesCache = {};
let routeCatalog = [];

let selectedRouteId = "";
let selectedBusId = "";
let currentBusLocation = null;
let currentStopLocation = null;
let lastEtaFetchTs = 0;
let etaRequestInFlight = false;
let hasNearStopNotified = false;
let lastNotifiedEta = null; // remember last ETA {@link updateEtaAndGeofence} notified to avoid repeats

const studentUi = {};

function setupSiteLoader() {
    const loader = document.getElementById("site-loader");
    if (!loader) {
        document.body.classList.add("is-loaded");
        return;
    }

    const startTime = performance.now();
    const minVisibleMs = 700;
    let finished = false;

    const hideLoader = () => {
        if (finished) return;
        finished = true;
        document.body.classList.add("is-loaded");
        setTimeout(() => {
            loader.remove();
        }, 650);
    };

    const completeAfterMinimum = () => {
        const elapsed = performance.now() - startTime;
        const delay = Math.max(0, minVisibleMs - elapsed);
        setTimeout(hideLoader, delay);
    };

    if (document.readyState === "complete") {
        completeAfterMinimum();
    } else {
        window.addEventListener("load", completeAfterMinimum, { once: true });
    }

    setTimeout(completeAfterMinimum, 3200);
}

function initializeDatabase() {
    const { db, error } = initializeLocalDatabase();
    if (error) {
        console.warn(error);
        return null;
    }
    return db;
}

function initMap() {
    const mapContainer = document.getElementById("map");
    if (!mapContainer || typeof L === "undefined") return;

    // prepare bus icon once Leaflet is confirmed available
    if (!busIcon) {
        busIcon = L.icon({
            iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABRklEQVRYR+2W0Q2CMBBFz0GALIWYAiRA3YELkhgAsI6YT+5utY4Sp3SCXPt0HuOs+3qKPPP5z4z//iLnQ0kIVXOxBJP8LMULgMFNhkr1dCIjEERqA/Ycsv+FY0fw/Q6quxoA3gFe37ui0ARiE1AP+0xvzFjIyIvJO5Yyt6OjkZugiPEbD+sfr5PVzE+ig6rkUexfz/WG7gAmoAsBxcB0GOL9VFQLrAE1VMQwOItL0Cx8AnRNPAZIcYBvVbCcQUeHzkHgBSkg/YASHAOL6FSw/Au9XhRWBgUueOx8Fy3zonVAEub3KZVE0j0A3/iQhyfXw1p6YKzAXjAOGqgXkd07NVPu4MvCA7HJjG+21bXUCuABcgA+DHr/rRLJjwAaL2ENs0CEQAAAAAElFTkSuQmCC",
            iconSize: [32, 32],
            iconAnchor: [16, 32],
            popupAnchor: [0, -32]
        });
    }

    if (!map) {
        map = L.map("map", {
            zoomControl: true,
            minZoom: 11,
            maxZoom: 18
        }).setView(SOLAPUR_CENTER, 13);

        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19
        }).addTo(map);

        const cityBounds = L.latLngBounds(SOLAPUR_BOUNDS);
        map.setMaxBounds(cityBounds.pad(0.15));
        map.panInsideBounds(cityBounds, { animate: false });

        L.circle(SOLAPUR_CENTER, {
            radius: 7200,
            color: "#2f6cff",
            fillColor: "#8cb3ff",
            fillOpacity: 0.12,
            weight: 2,
            dashArray: "6 6"
        })
            .addTo(map)
            .bindPopup("Solapur City Coverage Zone");

        routeStopsLayer = L.layerGroup().addTo(map);

        // initialize OSRM router if Leaflet Routing Machine is available
        if (L.Routing && L.Routing.osrmv1) {
            osrmRouter = L.Routing.osrmv1({ serviceUrl: 'https://router.project-osrm.org/route/v1' });
        }

        map.on("click", (event) => {
            setStudentStop(event.latlng.lat, event.latlng.lng, true);
        });
    } else {
        map.invalidateSize();
    }
}

function normalizeLatLng(point) {
    if (!point) return null;

    if (Array.isArray(point) && point.length >= 2) {
        const latArr = Number(point[0]);
        const lngArr = Number(point[1]);
        if (Number.isFinite(latArr) && Number.isFinite(lngArr)) {
            return { lat: latArr, lng: lngArr };
        }
    }

    const lat = Number(point.lat ?? point.latitude);
    const lng = Number(point.lng ?? point.longitude);

    if (Number.isFinite(lat) && Number.isFinite(lng)) {
        return { lat, lng };
    }

    return null;
}

function normalizeLabel(value, fallback) {
    const text = String(value || "").trim();
    return text || fallback;
}

function extractBusLocation(busData) {
    const candidates = [
        busData?.location,
        busData?.liveLocation,
        busData?.currentLocation,
        busData?.coords,
        { lat: busData?.lat, lng: busData?.lng }
    ];

    for (const candidate of candidates) {
        const normalized = normalizeLatLng(candidate);
        if (normalized) {
            return {
                ...normalized,
                timestamp: candidate?.timestamp || busData?.lastUpdated || null
            };
        }
    }

    return null;
}

function extractRoutePoints(busData, routeData) {
    const routeCandidates = [
        routeData?.points,
        routeData?.routeCoordinates,
        routeData?.polyline,
        busData?.route,
        busData?.routeCoordinates,
        busData?.routePoints,
        busData?.staticRoute,
        busData?.polyline
    ];

    for (const route of routeCandidates) {
        if (!Array.isArray(route)) continue;

        const points = route
            .map((point) => normalizeLatLng(point))
            .filter(Boolean)
            .map((point) => [point.lat, point.lng]);

        if (points.length > 1) {
            return points;
        }
    }

    return [];
}

function extractDriver(busData) {
    const driver = busData?.driver || busData?.driverInfo || {};

    return {
        name: driver.name || busData?.driverName || "Driver not assigned",
        phone: driver.phone || busData?.driverPhone || "",
        photo: driver.photoUrl || driver.photo || busData?.driverPhoto || "./logo.jpeg"
    };
}

function buildStopsFromCollection(collection) {
    if (!Array.isArray(collection)) return [];

    return collection
        .map((stop, index) => {
            const coords = normalizeLatLng(stop);
            if (!coords) return null;

            return {
                name: normalizeLabel(stop?.name || stop?.stopName || stop?.label, `Stop ${index + 1}`),
                lat: coords.lat,
                lng: coords.lng
            };
        })
        .filter(Boolean);
}

function sampleStopsFromRoute(routePoints) {
    if (!Array.isArray(routePoints) || !routePoints.length) return [];

    const total = routePoints.length;
    const maxStops = Math.min(8, total);

    if (total <= maxStops) {
        return routePoints.map((point, index) => ({
            name: `Stop ${index + 1}`,
            lat: point[0],
            lng: point[1]
        }));
    }

    const indexes = new Set([0, total - 1]);
    const step = (total - 1) / (maxStops - 1);

    for (let i = 1; i < maxStops - 1; i += 1) {
        indexes.add(Math.round(i * step));
    }

    return [...indexes]
        .sort((a, b) => a - b)
        .map((index, position) => ({
            name: `Stop ${position + 1}`,
            lat: routePoints[index][0],
            lng: routePoints[index][1]
        }));
}

function extractRouteStops(busData, routeData, routePoints) {
    const candidates = [
        routeData?.stops,
        routeData?.stopList,
        routeData?.stations,
        busData?.routeStops,
        busData?.stops,
        busData?.stopList
    ];

    for (const candidate of candidates) {
        const parsed = buildStopsFromCollection(candidate);
        if (parsed.length) {
            return parsed;
        }
    }

    return sampleStopsFromRoute(routePoints);
}

function extractPreferredStop(busData, stops) {
    const stopCandidates = [
        busData?.studentStop,
        busData?.destination,
        busData?.defaultStop,
        busData?.stop,
        stops[0]
    ];

    for (const stop of stopCandidates) {
        const normalized = normalizeLatLng(stop);
        if (normalized) return normalized;
    }

    return null;
}

function updateDriverIdentity(driver) {
    if (!studentUi.driverName) return;

    studentUi.driverName.textContent = driver.name || "Driver not assigned";

    if (studentUi.driverPhoto) {
        studentUi.driverPhoto.src = driver.photo || "./logo.jpeg";
    }

    if (!studentUi.driverPhone) return;

    if (driver.phone) {
        const normalizedPhone = String(driver.phone).replace(/\s+/g, "");
        studentUi.driverPhone.textContent = driver.phone;
        studentUi.driverPhone.href = `tel:${normalizedPhone}`;
        studentUi.driverPhone.classList.remove("disabled");
    } else {
        studentUi.driverPhone.textContent = "Phone unavailable";
        studentUi.driverPhone.href = "javascript:void(0)";
        studentUi.driverPhone.classList.add("disabled");
    }
}

function updateBusMarker(location, busLabel) {
    if (!map) return;

    const coords = [location.lat, location.lng];
    const popupText = `${busLabel} live at ${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`;

    const markerOptions = busIcon ? { icon: busIcon } : {};

    if (!busMarker) {
        busMarker = L.marker(coords, markerOptions).addTo(map).bindPopup(popupText).openPopup();
        map.flyTo(coords, 14, { duration: 1.2 });
        return;
    }

    busMarker.setLatLng(coords).bindPopup(popupText);
}

function updateRoutePolyline(routePoints) {
    if (!map) return;

    if (routePolyline) {
        map.removeLayer(routePolyline);
        routePolyline = null;
    }

    if (!routePoints.length) return;

    // If OSRM router is available, request a road-following route
    if (osrmRouter && routePoints.length >= 2) {
        // build waypoints (preserve intermediate points if provided)
        const waypoints = routePoints.map((pt) => L.Routing.waypoint(L.latLng(pt[0], pt[1])));

        osrmRouter.route(waypoints, (err, routes) => {
            if (err || !routes || !routes.length) {
                // fallback to straight polyline
                routePolyline = L.polyline(routePoints, {
                    color: "#2f6cff",
                    weight: 5,
                    opacity: 0.82,
                    lineJoin: "round"
                }).addTo(map);
                routeCoordinates = routePoints.map((p) => ({ lat: p[0], lng: p[1] }));
                lastRouteSummary = null;
                return;
            }

            const route = routes[0];
            // some router builds a summary object; normalize expected fields
            lastRouteSummary = {};
            if (route.summary) {
                lastRouteSummary.totalDistance = route.summary.totalDistance || route.summary.total_distance || route.summary.length || route.summary.distance || null;
                lastRouteSummary.totalTime = route.summary.totalTime || route.summary.total_time || route.summary.time || route.summary.duration || null;
            }

            // normalize coordinates
            routeCoordinates = (route.coordinates || []).map((c) => ({ lat: c.lat, lng: c.lng }));

            if (routePolyline) map.removeLayer(routePolyline);
            routePolyline = L.polyline(routeCoordinates.length ? routeCoordinates.map((c) => [c.lat, c.lng]) : routePoints, {
                color: "#2f6cff",
                weight: 5,
                opacity: 0.92,
                lineJoin: "round"
            }).addTo(map);

            // fit map to route
            try { map.fitBounds(routePolyline.getBounds(), { padding: [40, 40] }); } catch (e) {}
        });
        return;
    }

    // fallback: draw straight polyline between provided points
    routePolyline = L.polyline(routePoints, {
        color: "#2f6cff",
        weight: 5,
        opacity: 0.82,
        lineJoin: "round"
    }).addTo(map);
    routeCoordinates = routePoints.map((p) => ({ lat: p[0], lng: p[1] }));
}

function renderRouteStops(stops) {
    const list = studentUi.routeStopsList;
    if (list) {
        list.innerHTML = "";
    }

    if (routeStopsLayer) {
        routeStopsLayer.clearLayers();
    }

    if (!stops.length) {
        if (list) {
            const placeholder = document.createElement("li");
            placeholder.className = "stop-placeholder";
            placeholder.textContent = "No stops available for this route.";
            list.appendChild(placeholder);
        }
        return;
    }

    stops.forEach((stop) => {
        if (list) {
            const item = document.createElement("li");
            item.className = "stop-item";

            const button = document.createElement("button");
            button.type = "button";
            button.className = "stop-select-btn";
            button.innerHTML = `<span>${stop.name}</span>`;
            button.addEventListener("click", () => {
                setStudentStop(stop.lat, stop.lng, true);
                if (studentUi.busStatusText) {
                    studentUi.busStatusText.textContent = `${stop.name} selected as your stop.`;
                }
            });

            item.appendChild(button);
            list.appendChild(item);
        }

        if (routeStopsLayer) {
            L.circleMarker([stop.lat, stop.lng], {
                radius: 6,
                color: "#285dbb",
                fillColor: "#ffffff",
                fillOpacity: 1,
                weight: 2
            })
                .addTo(routeStopsLayer)
                .bindTooltip(stop.name, { direction: "top" });
        }
    });
}

function setAssignedBusText(routeName, busId, busData) {
    if (!studentUi.selectedBusLabel) return;

    const busNumber = busData?.busNumber || busId || "--";
    const routeText = routeName ? `${routeName} | ` : "";
    studentUi.selectedBusLabel.textContent = `${routeText}Assigned bus: ${busNumber}`;
}

function setStudentStop(lat, lng, shouldPan) {
    if (!map) return;

    const normalized = normalizeLatLng({ lat, lng });
    if (!normalized) return;

    currentStopLocation = normalized;

    const coords = [normalized.lat, normalized.lng];

    if (!stopMarker) {
        stopMarker = L.marker(coords).addTo(map).bindPopup("Your selected stop");
    } else {
        stopMarker.setLatLng(coords);
    }

    if (!geofenceCircle) {
        geofenceCircle = L.circle(coords, {
            radius: GEOFENCE_RADIUS_METERS,
            color: "#ef7f49",
            fillColor: "#ffb996",
            fillOpacity: 0.18,
            weight: 2
        }).addTo(map);
    } else {
        geofenceCircle.setLatLng(coords);
    }

    if (shouldPan) {
        map.flyTo(coords, Math.max(map.getZoom(), 14), { duration: 1.1 });
    }

    updateEtaAndGeofence(true);
}

function clearSelectedBusState() {
    selectedBusId = "";
    currentBusLocation = null;

    if (selectedBusRef && selectedBusListener) {
        selectedBusRef.off("value", selectedBusListener);
    }

    selectedBusRef = null;
    selectedBusListener = null;

    if (busMarker && map) {
        map.removeLayer(busMarker);
        busMarker = null;
    }

    if (routePolyline && map) {
        map.removeLayer(routePolyline);
        routePolyline = null;
    }

    if (routeStopsLayer) {
        routeStopsLayer.clearLayers();
    }

    renderRouteStops([]);

    if (studentUi.etaDisplay) {
        studentUi.etaDisplay.textContent = "Arriving in -- mins";
    }

    if (studentUi.distanceDisplay) {
        studentUi.distanceDisplay.textContent = "Distance to stop: --";
    }

    if (studentUi.selectedBusLabel) {
        studentUi.selectedBusLabel.textContent = "Assigned bus: --";
    }
}

function showProximityAlert(distanceMeters) {
    if (!studentUi.proximityAlert) return;

    studentUi.proximityAlert.classList.add("show");
    studentUi.proximityAlert.textContent = `Bus is ${Math.round(distanceMeters)} meters away. Reach your stop now.`;

    if (hasNearStopNotified) return;
    hasNearStopNotified = true;

    if ("Notification" in window && Notification.permission === "granted") {
        new Notification("Bus Nearby Alert", {
            body: `Your selected bus is ${Math.round(distanceMeters)}m from your stop.`
        });
    }
}

function hideProximityAlert() {
    if (!studentUi.proximityAlert) return;
    studentUi.proximityAlert.classList.remove("show");
}

function haversineDistanceMeters(origin, destination) {
    const toRad = (value) => (value * Math.PI) / 180;
    const earthRadius = 6371000;

    const dLat = toRad(destination.lat - origin.lat);
    const dLng = toRad(destination.lng - origin.lng);

    const lat1 = toRad(origin.lat);
    const lat2 = toRad(destination.lat);

    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadius * c;
}

function routeDistanceMeters(coords) {
    if (!Array.isArray(coords) || coords.length < 2) return 0;
    let d = 0;
    for (let i = 1; i < coords.length; i++) {
        d += haversineDistanceMeters({ lat: coords[i-1].lat, lng: coords[i-1].lng }, { lat: coords[i].lat, lng: coords[i].lng });
    }
    return d;
}

function findNearestIndex(point, coords) {
    if (!point || !Array.isArray(coords) || !coords.length) return -1;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < coords.length; i++) {
        const d = haversineDistanceMeters(point, coords[i]);
        if (d < bestDist) {
            bestDist = d;
            best = i;
        }
    }
    return best;
}

async function fetchEtaMinutes(origin, destination) {
    const apiKey = window.APP_CONFIG?.googleDistanceMatrixApiKey;
    if (!apiKey || String(apiKey).includes("YOUR_GOOGLE")) {
        return null;
    }

    const params = new URLSearchParams({
        origins: `${origin.lat},${origin.lng}`,
        destinations: `${destination.lat},${destination.lng}`,
        mode: "driving",
        units: "metric",
        departure_time: "now",
        key: apiKey
    });

    const endpoint = `https://maps.googleapis.com/maps/api/distancematrix/json?${params.toString()}`;

    try {
        const response = await fetch(endpoint);
        if (!response.ok) return null;

        const data = await response.json();
        if (data.status !== "OK") return null;

        const element = data.rows?.[0]?.elements?.[0];
        if (!element || element.status !== "OK") return null;

        const minutes = Math.max(1, Math.round((element.duration?.value || 0) / 60));
        return minutes;
    } catch (error) {
        return null;
    }
}

async function updateEtaAndGeofence(forceEta) {
    if (!currentBusLocation || !currentStopLocation) return;
    if (!studentUi.distanceDisplay || !studentUi.etaDisplay) return;

    const distance = haversineDistanceMeters(currentBusLocation, currentStopLocation);
    studentUi.distanceDisplay.textContent = `Distance to stop: ${Math.round(distance)} meters`;

    if (distance < GEOFENCE_RADIUS_METERS) {
        showProximityAlert(distance);
    } else {
        hasNearStopNotified = false;
        hideProximityAlert();
    }

    const now = Date.now();
    if (!forceEta && now - lastEtaFetchTs < ETA_REFRESH_MS) return;
    if (etaRequestInFlight) return;

    etaRequestInFlight = true;
    lastEtaFetchTs = now;

    // Prefer route-based ETA if we have a computed route and summary
    if (Array.isArray(routeCoordinates) && routeCoordinates.length > 1 && lastRouteSummary && lastRouteSummary.totalTime) {
        const busIdx = findNearestIndex(currentBusLocation, routeCoordinates);
        const stopIdx = findNearestIndex(currentStopLocation, routeCoordinates);

        if (busIdx >= 0 && stopIdx >= 0 && stopIdx >= busIdx) {
            // sum distances along route between busIdx and stopIdx
            let remMeters = 0;
            for (let i = busIdx + 1; i <= stopIdx; i++) {
                remMeters += haversineDistanceMeters(routeCoordinates[i - 1], routeCoordinates[i]);
            }

            const totalMet = lastRouteSummary.totalDistance || routeDistanceMeters(routeCoordinates) || 1;
            const totalSec = lastRouteSummary.totalTime || Math.round(totalMet / 11.11);
            const remSec = Math.round(totalSec * (remMeters / totalMet));
            const minutes = Math.max(1, Math.round(remSec / 60));
            studentUi.etaDisplay.textContent = `Arriving in ${minutes} mins`;
            if (Notification.permission === "granted" && minutes !== lastNotifiedEta) {
                lastNotifiedEta = minutes;
                new Notification("Bus ETA", { body: `Your bus will arrive in ${minutes} minutes.` });
            }
            etaRequestInFlight = false;
            return;
        }
    }

    // fallback to Distance Matrix (Google) when configured, otherwise simple heuristic
    const etaMinutes = await fetchEtaMinutes(currentBusLocation, currentStopLocation);

    if (etaMinutes !== null) {
        studentUi.etaDisplay.textContent = `Arriving in ${etaMinutes} mins`;
        if (Notification.permission === "granted" && etaMinutes !== lastNotifiedEta) {
            lastNotifiedEta = etaMinutes;
            new Notification("Bus ETA", {
                body: `Your bus will arrive in ${etaMinutes} minutes.`
            });
        }
    } else {
        const fallbackMins = Math.max(1, Math.round((distance / 1000) / 24 * 60));
        studentUi.etaDisplay.textContent = `Arriving in ${fallbackMins} mins`;
    }

    etaRequestInFlight = false;
}

function sanitizeStatus(status) {
    return String(status || "").trim().toLowerCase();
}

function pickBestBusForRoute(routeEntry) {
    if (!routeEntry || !routeEntry.busIds.length) return "";

    let bestBusId = routeEntry.busIds[0];
    let bestScore = -1;

    routeEntry.busIds.forEach((busId) => {
        const bus = busesCache[busId] || {};
        const hasLocation = Boolean(extractBusLocation(bus));
        const status = sanitizeStatus(bus.status);
        const isActive = status === "active" || status === "delayed" || status === "traffic jam" || status === "breakdown";

        let score = 0;
        if (isActive) score += 2;
        if (hasLocation) score += 2;

        if (score > bestScore) {
            bestScore = score;
            bestBusId = busId;
        }
    });

    return bestBusId;
}

function buildRouteCatalog() {
    const mapByRoute = new Map();

    Object.entries(busesCache).forEach(([busId, busData]) => {
        const routeData = routesCache[busId] || {};

        const routeId = normalizeLabel(
            routeData.routeId || busData.routeId || routeData.routeName || busData.routeName || busId,
            busId
        );

        const routeName = normalizeLabel(
            routeData.routeName || busData.routeName || busData.routeLabel,
            `Route ${busData.busNumber || busId}`
        );

        if (!mapByRoute.has(routeId)) {
            mapByRoute.set(routeId, {
                id: routeId,
                name: routeName,
                busIds: []
            });
        }

        mapByRoute.get(routeId).busIds.push(busId);
    });

    return [...mapByRoute.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function populateRouteDropdown() {
    const select = studentUi.routeSelect;
    if (!select) return;

    const previousRouteId = selectedRouteId || select.value;
    routeCatalog = buildRouteCatalog();

    select.innerHTML = "";

    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = "Select a route";
    select.appendChild(defaultOption);

    routeCatalog.forEach((route) => {
        const option = document.createElement("option");
        option.value = route.id;
        option.textContent = route.name;
        select.appendChild(option);
    });

    if (!routeCatalog.length) {
        if (studentUi.busStatusText) {
            studentUi.busStatusText.textContent = "No routes available right now.";
        }
        clearSelectedBusState();
        return;
    }

    const nextRouteId = routeCatalog.some((route) => route.id === previousRouteId)
        ? previousRouteId
        : routeCatalog[0].id;

    select.value = nextRouteId;
    handleRouteSelection(nextRouteId);
}

function renderRouteAndBus(routeEntry, busId, busData) {
    const routeData = routesCache[busId] || {};
    const routePoints = extractRoutePoints(busData, routeData);
    const routeStops = extractRouteStops(busData, routeData, routePoints);
    const preferredStop = extractPreferredStop(busData, routeStops);

    updateRoutePolyline(routePoints);
    renderRouteStops(routeStops);
    setAssignedBusText(routeEntry?.name || "", busId, busData);

    const driver = extractDriver(busData);
    updateDriverIdentity(driver);

    const location = extractBusLocation(busData);
    if (location) {
        currentBusLocation = location;
        updateBusMarker(location, busData.busNumber || busId);

        if (studentUi.busStatusText) {
            studentUi.busStatusText.textContent = `${busData.busNumber || busId} live update received.`;
        }
    } else if (studentUi.busStatusText) {
        studentUi.busStatusText.textContent = `${busData.busNumber || busId} location not available yet.`;
    }

    if (!currentStopLocation && preferredStop) {
        setStudentStop(preferredStop.lat, preferredStop.lng, false);
    }

    if (location && currentStopLocation) {
        updateEtaAndGeofence(true);
    }
}

function selectBus(busId, routeEntry) {
    if (!appDb || !busId) {
        clearSelectedBusState();
        return;
    }

    if (selectedBusId === busId && selectedBusRef && selectedBusListener) {
        const cachedBus = busesCache[busId] || {};
        renderRouteAndBus(routeEntry, busId, cachedBus);
        return;
    }

    if (selectedBusRef && selectedBusListener) {
        selectedBusRef.off("value", selectedBusListener);
    }

    selectedBusId = busId;
    hasNearStopNotified = false;

    selectedBusRef = appDb.ref(`buses/${busId}`);
    selectedBusListener = (snapshot) => {
        const busData = snapshot.val() || {};
        renderRouteAndBus(routeEntry, busId, busData);
    };

    selectedBusRef.on("value", selectedBusListener);
}

function handleRouteSelection(routeId) {
    selectedRouteId = routeId;

    const routeEntry = routeCatalog.find((route) => route.id === routeId);
    if (!routeEntry) {
        clearSelectedBusState();
        if (studentUi.busStatusText) {
            studentUi.busStatusText.textContent = "Select a route to start tracking.";
        }
        return;
    }

    const isCurrentBusInRoute = routeEntry.busIds.includes(selectedBusId);
    const busId = isCurrentBusInRoute ? selectedBusId : pickBestBusForRoute(routeEntry);

    if (!busId) {
        clearSelectedBusState();
        if (studentUi.busStatusText) {
            studentUi.busStatusText.textContent = `No buses assigned to ${routeEntry.name}.`;
        }
        return;
    }

    selectBus(busId, routeEntry);
}

function bindStudentControls() {
    if (!studentUi.useMyStopBtn || !studentUi.routeSelect) return;

    studentUi.useMyStopBtn.addEventListener("click", () => {
        if (!navigator.geolocation) {
            studentUi.busStatusText.textContent = "Geolocation not supported in this browser.";
            return;
        }

        navigator.geolocation.getCurrentPosition(
            (position) => {
                setStudentStop(position.coords.latitude, position.coords.longitude, true);
                studentUi.busStatusText.textContent = "Using your current location as stop.";
            },
            () => {
                studentUi.busStatusText.textContent = "Unable to fetch your current location.";
            },
            { enableHighAccuracy: true, timeout: 10000 }
        );
    });

    studentUi.routeSelect.addEventListener("change", (event) => {
        handleRouteSelection(event.target.value);
    });
}

function requestNotificationPermission() {
    if (!("Notification" in window)) return;

    if (Notification.permission === "default") {
        Notification.requestPermission();
    }
}

function initializeRevealAnimations() {
    const targets = [
        ...document.querySelectorAll(".hero"),
        ...document.querySelectorAll(".hero-stats article"),
        ...document.querySelectorAll(".role-card"),
        ...document.querySelectorAll(".contact-shortcut"),
        ...document.querySelectorAll(".page-intro"),
        ...document.querySelectorAll(".sidebar-card"),
        ...document.querySelectorAll(".map-column"),
        ...document.querySelectorAll('[data-page="driver"] .card'),
        ...document.querySelectorAll('[data-page="admin"] .panel'),
        ...document.querySelectorAll('[data-page="contact"] .contact-card')
    ];

    if (!targets.length) return;

    targets.forEach((target, index) => {
        target.classList.add("reveal-target");
        target.style.setProperty("--reveal-delay", `${Math.min(index * 55, 520)}ms`);
    });

    if (!("IntersectionObserver" in window)) {
        targets.forEach((target) => target.classList.add("in-view"));
        return;
    }

    const observer = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add("in-view");
                observer.unobserve(entry.target);
            });
        },
        {
            threshold: 0.14,
            rootMargin: "0px 0px -8% 0px"
        }
    );

    targets.forEach((target) => observer.observe(target));
}

function initializeRoleCardTilt() {
    const roleCards = document.querySelectorAll(".role-card");
    if (!roleCards.length) return;

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) return;

    roleCards.forEach((card) => {
        card.addEventListener("mousemove", (event) => {
            const rect = card.getBoundingClientRect();
            const x = event.clientX - rect.left;
            const y = event.clientY - rect.top;
            const px = x / rect.width;
            const py = y / rect.height;

            const rotateY = (px - 0.5) * 13;
            const rotateX = (0.5 - py) * 11;

            card.style.setProperty("--rx", `${rotateX.toFixed(2)}deg`);
            card.style.setProperty("--ry", `${rotateY.toFixed(2)}deg`);
            card.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
            card.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
        });

        card.addEventListener("mouseleave", () => {
            card.style.setProperty("--rx", "0deg");
            card.style.setProperty("--ry", "0deg");
            card.style.setProperty("--mx", "50%");
            card.style.setProperty("--my", "50%");
        });
    });
}

function initializeDashboardTilt() {
    const cards = [
        ...document.querySelectorAll(".sidebar-card"),
        ...document.querySelectorAll('[data-page="driver"] .card'),
        ...document.querySelectorAll('[data-page="admin"] .panel'),
        ...document.querySelectorAll('[data-page="contact"] .contact-card')
    ];

    if (!cards.length) return;

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isCoarsePointer = window.matchMedia("(pointer: coarse)").matches;
    if (prefersReducedMotion || isCoarsePointer) return;

    cards.forEach((card) => {
        card.addEventListener("mousemove", (event) => {
            const rect = card.getBoundingClientRect();
            const px = (event.clientX - rect.left) / rect.width;
            const py = (event.clientY - rect.top) / rect.height;

            const rotateY = (px - 0.5) * 7;
            const rotateX = (0.5 - py) * 6;

            card.style.setProperty("--panel-rx", `${rotateX.toFixed(2)}deg`);
            card.style.setProperty("--panel-ry", `${rotateY.toFixed(2)}deg`);
        });

        card.addEventListener("mouseleave", () => {
            card.style.setProperty("--panel-rx", "0deg");
            card.style.setProperty("--panel-ry", "0deg");
        });
    });
}

function initializeHeroParallax() {
    const hero = document.querySelector(".hero");
    if (!hero) return;

    const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReducedMotion) return;

    hero.addEventListener("mousemove", (event) => {
        const rect = hero.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width;
        const y = (event.clientY - rect.top) / rect.height;
        hero.style.setProperty("--hero-glow-x", `${(x * 100).toFixed(1)}%`);
        hero.style.setProperty("--hero-glow-y", `${(y * 100).toFixed(1)}%`);
    });

    hero.addEventListener("mouseleave", () => {
        hero.style.setProperty("--hero-glow-x", "50%");
        hero.style.setProperty("--hero-glow-y", "50%");
    });
}

function initializeVisualEnhancements() {
    initializeRevealAnimations();
    initializeRoleCardTilt();
    initializeDashboardTilt();
    initializeHeroParallax();
}

function initializeStudentRealtimeFeatures() {
    studentUi.routeSelect = document.getElementById("route-select");
    studentUi.selectedBusLabel = document.getElementById("selected-bus-label");
    studentUi.busStatusText = document.getElementById("bus-status-text");
    studentUi.driverPhoto = document.getElementById("driver-photo");
    studentUi.driverName = document.getElementById("driver-name");
    studentUi.driverPhone = document.getElementById("driver-phone");
    studentUi.useMyStopBtn = document.getElementById("use-my-stop-btn");
    studentUi.etaDisplay = document.getElementById("eta-display");
    studentUi.distanceDisplay = document.getElementById("distance-display");
    studentUi.proximityAlert = document.getElementById("proximity-alert");
    studentUi.routeStopsList = document.getElementById("route-stops-list");

    if (!studentUi.routeSelect || !studentUi.busStatusText) return;

    initMap();
    bindStudentControls();
    requestNotificationPermission();

    appDb = initializeDatabase();
    if (!appDb) {
        studentUi.busStatusText.textContent = "Local database is unavailable in this browser.";
        return;
    }

    busesRef = appDb.ref("buses");
    routesRef = appDb.ref("routes");

    busesListener = (snapshot) => {
        busesCache = snapshot.val() || {};
        populateRouteDropdown();
    };

    routesListener = (snapshot) => {
        routesCache = snapshot.val() || {};
        populateRouteDropdown();
    };

    busesRef.on("value", busesListener);
    routesRef.on("value", routesListener);
}

document.addEventListener("DOMContentLoaded", () => {
    setupSiteLoader();
    initializeVisualEnhancements();
    initializeStudentRealtimeFeatures();
});
