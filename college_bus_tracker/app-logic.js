import { initializeLocalDatabase } from "./local-db.js";

(() => {
    const page = document.body?.dataset?.page;
    if (!page) return;

    const SOLAPUR_CENTER = [17.6599, 75.9064];
    const OFFLINE_THRESHOLD_MS = 120000;

    // icon used on maps to represent a bus location
    const busIcon = L.icon({
        iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABRklEQVRYR+2W0Q2CMBBFz0GALIWYAiRA3YELkhgAsI6YT+5utY4Sp3SCXPt0HuOs+3qKPPP5z4z//iLnQ0kIVXOxBJP8LMULgMFNhkr1dCIjEERqA/Ycsv+FY0fw/Q6quxoA3gFe37ui0ARiE1AP+0xvzFjIyIvJO5Yyt6OjkZugiPEbD+sfr5PVzE+ig6rkUexfz/WG7gAmoAsBxcB0GOL9VFQLrAE1VMQwOItL0Cx8AnRNPAZIcYBvVbCcQUeHzkHgBSkg/YASHAOL6FSw/Au9XhRWBgUueOx8Fy3zonVAEub3KZVE0j0A3/iQhyfXw1p6YKzAXjAOGqgXkd07NVPu4MvCA7HJjG+21bXUCuABcgA+DHr/rRLJjwAaL2ENs0CEQAAAAAElFTkSuQmCC",
        iconSize: [32, 32],
        iconAnchor: [16, 32],
        popupAnchor: [0, -32]
    });

    const appState = {
        db: null,
        driver: {
            busId: null,
            busNumber: null,
            driverName: null,
            tripActive: false,
            watchId: null,
            pushIntervalId: null,
            latestPosition: null,
            lastPushAt: 0
        },
        admin: {
            map: null,
            markers: new Map(),
            busesCache: {},
            hasFittedBounds: false,
            initialized: false,
            busFeedBound: false,
            selectedBusId: null
        }
    };

    function getAdminCredentials() {
        const config = window.APP_CONFIG?.adminAuth || {};
        return {
            name: String(config.name || "Admin"),
            id: String(config.id || "ADMIN001"),
            password: String(config.password || "Admin@123")
        };
    }

    function initDatabase() {
        return initializeLocalDatabase();
    }

    function onceValue(reference) {
        return reference.once("value");
    }

    function setMessage(element, text, tone = "info") {
        if (!element) return;
        element.textContent = text;
        element.className = `message ${tone}`;
    }

    function formatTimestamp(timestamp) {
        const time = Number(timestamp);
        if (!Number.isFinite(time) || time <= 0) return "--";

        const date = new Date(time);
        return date.toLocaleString("en-IN", {
            hour12: true,
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit"
        });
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
            if (normalized) return normalized;
        }

        return null;
    }

    function sanitizeStatus(status) {
        const value = String(status || "Inactive").trim();
        return value || "Inactive";
    }

    function statusClass(status) {
        return `status-${sanitizeStatus(status).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    }

    function isActiveBusStatus(status) {
        const value = sanitizeStatus(status).toLowerCase();
        return value === "active" || value === "delayed" || value === "traffic jam" || value === "breakdown";
    }

    function normalizeText(value) {
        return String(value || "").trim().toLowerCase();
    }

    function normalizeBusCode(value) {
        return normalizeText(value).replace(/[^a-z0-9]/g, "");
    }

    // ----------------------- DRIVER MODULE -----------------------

    function initDriverModule() {
        console.log("Initializing driver module...");

        const ui = {
            loginPanel: document.getElementById("driver-login-panel"),
            loginForm: document.getElementById("driver-login-form"),
            driverNameSelect: document.getElementById("driver-name"),
            routeSelect: document.getElementById("driver-route"),
            driverPasswordInput: document.getElementById("driver-password"),
            authMessage: document.getElementById("driver-auth-message"),

            dashboard: document.getElementById("driver-dashboard"),
            activeBus: document.getElementById("driver-active-bus"),
            tripState: document.getElementById("driver-trip-state"),
            locationText: document.getElementById("driver-location-text"),
            lastSyncText: document.getElementById("driver-last-sync"),
            alertState: document.getElementById("driver-alert-state"),
            statusMessage: document.getElementById("driver-status-message"),

            startBtn: document.getElementById("start-trip-btn"),
            endBtn: document.getElementById("end-trip-btn"),
            trafficBtn: document.getElementById("traffic-alert-btn"),
            breakdownBtn: document.getElementById("breakdown-alert-btn")
        };

        console.log("UI elements found:", {
            driverNameSelect: !!ui.driverNameSelect,
            routeSelect: !!ui.routeSelect,
            loginForm: !!ui.loginForm
        });

        const { db, error } = initDatabase();
        appState.db = db;
        console.log("Database initialized:", { db: !!db, error });

        if (error) {
            setMessage(ui.authMessage, error, "error");
        }

        // start with dropdowns disabled until options are fetched
        if (ui.driverNameSelect) {
            ui.driverNameSelect.disabled = true;
            ui.driverNameSelect.innerHTML = '<option value="">Loading drivers...</option>';
        }
        if (ui.routeSelect) {
            ui.routeSelect.disabled = true;
            ui.routeSelect.innerHTML = '<option value="">Loading routes...</option>';
        }

        // Immediately populate with fallback data for better UX
        console.log("Populating with initial data");
        populateInitialDriverData(ui);
        populateInitialRouteData(ui);

        // Then try to load from database
        loadDriverOptions(ui);
        loadRouteOptions(ui);

        // Add debug button listener
        const debugBtn = document.getElementById("debug-btn");
        if (debugBtn) {
            debugBtn.addEventListener("click", () => debugDatabase(ui));
        }

        ui.loginForm?.addEventListener("submit", (event) => handleDriverLogin(event, ui));
        ui.startBtn?.addEventListener("click", () => startTrip(ui));
        ui.endBtn?.addEventListener("click", () => endTrip(ui));
        ui.trafficBtn?.addEventListener("click", () => sendStatusAlert("Traffic Jam", ui));
        ui.breakdownBtn?.addEventListener("click", () => sendStatusAlert("Breakdown", ui));

        setDriverControlState(ui, false, false);
    }

    async function loadDriverOptions(ui) {
        console.log("loadDriverOptions called");

        if (!appState.db) {
            console.error("No database available - using fallback");
            populateDriverFallback(ui);
            return;
        }

        try {
            console.log("Fetching buses from database...");
            const busesSnap = await onceValue(appState.db.ref("buses"));
            const buses = busesSnap.val() || {};
            console.log("loadDriverOptions fetched buses:", buses);

            const driverNames = new Set();
            Object.values(buses).forEach(bus => {
                console.log("Processing bus:", bus.busId || "unknown", bus);
                if (bus.driver?.name) {
                    console.log("Found driver name in driver.name:", bus.driver.name);
                    driverNames.add(bus.driver.name);
                } else if (bus.driverName) {
                    console.log("Found driver name in driverName:", bus.driverName);
                    driverNames.add(bus.driverName);
                } else {
                    console.log("No driver name found in bus:", bus);
                }
            });

            console.log("Found driver names:", Array.from(driverNames));

            // populate select
            if (ui.driverNameSelect) {
                if (driverNames.size === 0) {
                    console.log("No drivers found, using fallback");
                    populateDriverFallback(ui);
                } else {
                    console.log("Populating select with", driverNames.size, "drivers");
                    ui.driverNameSelect.innerHTML = '<option value="">Select Driver</option>';
                    Array.from(driverNames).sort().forEach(name => {
                        console.log("Adding driver option:", name);
                        const option = document.createElement("option");
                        option.value = name;
                        option.textContent = name;
                        ui.driverNameSelect.appendChild(option);
                    });

                    // Remove reset button if it exists
                    const existingReset = ui.authMessage.parentNode.querySelector(".reset-btn");
                    if (existingReset) existingReset.remove();
                }
                ui.driverNameSelect.disabled = false;
                console.log("Driver select populated and enabled");
            } else {
                console.error("driverNameSelect element not found");
            }
        } catch (error) {
            console.error("Failed to load driver options:", error);
            populateDriverFallback(ui);
        }
    }

    function populateInitialDriverData(ui) {
        console.log("Populating initial driver data");
        const initialDrivers = ["Ramesh Patil", "Santosh Kale", "Mahesh Pawar"];

        if (ui.driverNameSelect) {
            ui.driverNameSelect.innerHTML = '<option value="">Select Driver</option>';
            initialDrivers.forEach(name => {
                const option = document.createElement("option");
                option.value = name;
                option.textContent = name;
                ui.driverNameSelect.appendChild(option);
            });
            ui.driverNameSelect.disabled = false;
            console.log("Initial driver data populated");
        }
    }

    function populateInitialRouteData(ui) {
        console.log("Populating initial route data");
        const initialRoutes = [
            { id: "railway-station-campus", name: "Railway Station - Campus" },
            { id: "hotgi-road-campus", name: "Hotgi Road - Campus" },
            { id: "jule-solapur-campus", name: "Jule Solapur - Campus" }
        ];

        if (ui.routeSelect) {
            ui.routeSelect.innerHTML = '<option value="">Select Route</option>';
            initialRoutes.forEach(route => {
                const option = document.createElement("option");
                option.value = route.id;
                option.textContent = route.name;
                ui.routeSelect.appendChild(option);
            });
            ui.routeSelect.disabled = false;
            console.log("Initial route data populated");
        }
    }

    function populateDriverFallback(ui) {
        console.log("Using fallback driver data");
        const fallbackDrivers = ["Ramesh Patil", "Santosh Kale", "Mahesh Pawar"];

        if (ui.driverNameSelect) {
            ui.driverNameSelect.innerHTML = '<option value="">Select Driver</option>';
            fallbackDrivers.forEach(name => {
                const option = document.createElement("option");
                option.value = name;
                option.textContent = name;
                ui.driverNameSelect.appendChild(option);
            });
            ui.driverNameSelect.disabled = false;

            setMessage(ui.authMessage, "Using fallback driver data. Database may be corrupted.", "warn");

            // Add a reset button
            const resetBtn = document.createElement("button");
            resetBtn.type = "button";
            resetBtn.textContent = "Reset Database";
            resetBtn.style.cssText = "margin-top: 10px; padding: 8px 16px; background: #ff7a45; color: white; border: none; border-radius: 6px; cursor: pointer;";
            resetBtn.onclick = () => resetLocalData(ui);

            const existingReset = ui.authMessage.parentNode.querySelector(".reset-btn");
            if (existingReset) existingReset.remove();

            resetBtn.className = "reset-btn";
            ui.authMessage.parentNode.appendChild(resetBtn);
        }
    }

    async function loadRouteOptions(ui) {
        console.log("loadRouteOptions called");

        if (!appState.db) {
            console.error("No database available for routes - using fallback");
            populateRouteFallback(ui);
            return;
        }

        try {
            console.log("Fetching routes from database...");
            const routesSnap = await onceValue(appState.db.ref("routes"));
            const routes = routesSnap.val() || {};
            console.log("loadRouteOptions fetched routes:", routes);

            if (ui.routeSelect) {
                if (Object.keys(routes).length === 0) {
                    console.log("No routes found, using fallback");
                    populateRouteFallback(ui);
                } else {
                    console.log("Populating select with", Object.keys(routes).length, "routes");
                    ui.routeSelect.innerHTML = '<option value="">Select Route</option>';
                    Object.values(routes).forEach(route => {
                        console.log("Adding route option:", route.routeName, route.routeId);
                        const option = document.createElement("option");
                        option.value = route.routeId;
                        option.textContent = route.routeName;
                        ui.routeSelect.appendChild(option);
                    });
                }
                ui.routeSelect.disabled = false;
                console.log("Route select populated and enabled");
            } else {
                console.error("routeSelect element not found");
            }
        } catch (error) {
            console.error("Failed to load route options:", error);
            populateRouteFallback(ui);
        }
    }

    function populateRouteFallback(ui) {
        console.log("Using fallback route data");
        const fallbackRoutes = [
            { id: "railway-station-campus", name: "Railway Station - Campus" },
            { id: "hotgi-road-campus", name: "Hotgi Road - Campus" },
            { id: "jule-solapur-campus", name: "Jule Solapur - Campus" }
        ];

        if (ui.routeSelect) {
            ui.routeSelect.innerHTML = '<option value="">Select Route</option>';
            fallbackRoutes.forEach(route => {
                const option = document.createElement("option");
                option.value = route.id;
                option.textContent = route.name;
                ui.routeSelect.appendChild(option);
            });
            ui.routeSelect.disabled = false;
        }
    }

    async function debugDatabase(ui) {
        try {
            console.log("=== DEBUG DATABASE ===");

            if (!appState.db) {
                console.error("No database available");
                alert("No database available");
                return;
            }

            console.log("Database object:", appState.db);

            const busesSnap = await onceValue(appState.db.ref("buses"));
            const buses = busesSnap.val() || {};
            console.log("BUSES:", buses);

            const routesSnap = await onceValue(appState.db.ref("routes"));
            const routes = routesSnap.val() || {};
            console.log("ROUTES:", routes);

            const driverNames = new Set();
            Object.values(buses).forEach(bus => {
                if (bus.driver?.name) {
                    driverNames.add(bus.driver.name);
                } else if (bus.driverName) {
                    driverNames.add(bus.driverName);
                }
            });
            console.log("DRIVER NAMES:", Array.from(driverNames));

            // Check localStorage
            const localStorageData = localStorage.getItem("college_bus_tracker_local_db_v1");
            console.log("LocalStorage data exists:", !!localStorageData);
            if (localStorageData) {
                try {
                    const parsed = JSON.parse(localStorageData);
                    console.log("LocalStorage parsed:", parsed);
                } catch (e) {
                    console.error("LocalStorage parse error:", e);
                }
            }

            alert(`Found ${Object.keys(buses).length} buses, ${Object.keys(routes).length} routes, ${driverNames.size} drivers\n\nCheck console for details.\n\nDriver names: ${Array.from(driverNames).join(", ")}`);
        } catch (error) {
            console.error("Debug failed:", error);
            alert("Debug failed: " + error.message);
        }
    }

    async function resetLocalData(ui) {
        try {
            // Clear local storage
            localStorage.removeItem("college_bus_tracker_local_db_v1");

            // Reset the database cache
            if (appState.db && appState.db.resetCache) {
                appState.db.resetCache();
            }

            // Reinitialize database
            const { db, error } = initDatabase();
            appState.db = db;

            if (error) {
                setMessage(ui.authMessage, `Failed to reset: ${error}`, "error");
                return;
            }

            // Reload options
            await loadDriverOptions(ui);
            await loadRouteOptions(ui);

            setMessage(ui.authMessage, "Sample data restored successfully!", "success");
        } catch (error) {
            console.error("Failed to reset data:", error);
            setMessage(ui.authMessage, `Reset failed: ${error.message}`, "error");
        }
    }

    async function handleDriverLogin(event, ui) {
        event.preventDefault();

        if (!appState.db) {
            setMessage(ui.authMessage, "Local database unavailable in this browser.", "error");
            return;
        }

        const enteredDriverName = ui.driverNameSelect.value.trim();
        const enteredRouteId = ui.routeSelect.value.trim();
        const enteredPassword = ui.driverPasswordInput.value || "";

        if (!enteredDriverName || !enteredRouteId || !enteredPassword) {
            setMessage(ui.authMessage, "Driver name, route, and password are required.", "warn");
            return;
        }

        try {
            const busesSnap = await onceValue(appState.db.ref("buses"));
            const buses = busesSnap.val() || {};

            // Find bus that matches the driver name and route
            const matching = Object.entries(buses).find(([busId, bus]) => {
                const driverName = bus?.driver?.name || bus?.driverName || "";
                const routeId = bus?.routeId || "";
                return normalizeText(driverName) === normalizeText(enteredDriverName) &&
                       routeId === enteredRouteId;
            });

            if (!matching) {
                setMessage(ui.authMessage, "No bus found for the selected driver and route combination.", "error");
                return;
            }

            const [busId, busData] = matching;
            const storedPassword = busData?.driver?.password || busData?.driverPassword || "";
            if (!storedPassword || storedPassword !== enteredPassword) {
                setMessage(ui.authMessage, "Invalid password. Please contact admin if you forgot your password.", "error");
                return;
            }

            // Get route name for display
            const routesSnap = await onceValue(appState.db.ref("routes"));
            const routes = routesSnap.val() || {};
            const routeData = routes[enteredRouteId] || {};
            const routeName = routeData.routeName || enteredRouteId;

            appState.driver.busId = busId;
            appState.driver.busNumber = busData.busNumber || busId;
            appState.driver.driverName = enteredDriverName;
            appState.driver.routeId = enteredRouteId;
            appState.driver.routeName = routeName;
            appState.driver.tripActive = false;
            appState.driver.latestPosition = null;
            appState.driver.lastPushAt = 0;

            const existingDriver = busData.driver || {};
            await appState.db.ref(`buses/${busId}`).update({
                busNumber: appState.driver.busNumber,
                driverName: enteredDriverName,
                driver: {
                    name: enteredDriverName,
                    phone: existingDriver.phone || busData.driverPhone || "",
                    photoUrl: existingDriver.photoUrl || busData.driverPhoto || "",
                    password: storedPassword
                },
                routeId: enteredRouteId,
                routeName: routeName,
                updatedAt: Date.now()
            });

            ui.activeBus.textContent = `${appState.driver.busNumber} (${busId}) - ${routeName}`;
            ui.tripState.textContent = "Inactive";
            ui.locationText.textContent = "Location: --";
            ui.lastSyncText.textContent = "Last Sync: --";
            ui.alertState.textContent = "Alert Status: None";

            ui.loginPanel?.classList.add("hidden");
            ui.dashboard.classList.remove("hidden");
            setDriverControlState(ui, true, false);

            setMessage(ui.authMessage, "Driver verified successfully.", "success");
            setMessage(ui.statusMessage, "Ready. Tap Start Trip and allow location access.", "info");
        } catch (error) {
            setMessage(ui.authMessage, `Login failed: ${error.message}`, "error");
        }
    }

    function setDriverControlState(ui, isLoggedIn, isTripActive) {
        if (ui.startBtn) ui.startBtn.disabled = !isLoggedIn || isTripActive;
        if (ui.endBtn) ui.endBtn.disabled = !isLoggedIn || !isTripActive;
        if (ui.trafficBtn) ui.trafficBtn.disabled = !isLoggedIn;
        if (ui.breakdownBtn) ui.breakdownBtn.disabled = !isLoggedIn;
    }

    async function startTrip(ui) {
        if (!appState.driver.busId) {
            setMessage(ui.statusMessage, "Login required before starting trip.", "warn");
            return;
        }

        if (!navigator.geolocation) {
            setMessage(ui.statusMessage, "Geolocation not supported in this browser.", "error");
            return;
        }

        if (appState.driver.tripActive) {
            setMessage(ui.statusMessage, "Trip already active.", "info");
            return;
        }

        appState.driver.tripActive = true;
        appState.driver.latestPosition = null;
        appState.driver.lastPushAt = 0;

        ui.tripState.textContent = "Active";
        setDriverControlState(ui, true, true);
        setMessage(ui.statusMessage, "Trip started. Allow location access in browser prompt...", "success");

        const busId = appState.driver.busId;
        const now = Date.now();

        try {
            await appState.db.ref(`buses/${busId}`).update({
                status: "Active",
                lastUpdated: now,
                timestamp: now,
                trip: {
                    state: "Active",
                    startedAt: now
                }
            });
        } catch (error) {
            appState.driver.tripActive = false;
            setDriverControlState(ui, true, false);
            setMessage(ui.statusMessage, `Unable to start trip: ${error.message}`, "error");
            return;
        }

        appState.driver.watchId = navigator.geolocation.watchPosition(
            (position) => {
                appState.driver.latestPosition = {
                    lat: position.coords.latitude,
                    lng: position.coords.longitude,
                    timestamp: Date.now()
                };

                ui.locationText.textContent =
                    `Location: ${appState.driver.latestPosition.lat.toFixed(5)}, ${appState.driver.latestPosition.lng.toFixed(5)}`;

                pushDriverLocation(ui, true);
            },
            (error) => {
                if (error.code === 1) {
                    setMessage(ui.statusMessage, "Location access denied. Please allow GPS permission.", "error");
                    return;
                }
                setMessage(ui.statusMessage, `GPS error: ${error.message}`, "error");
            },
            {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 15000
            }
        );

        appState.driver.pushIntervalId = window.setInterval(() => {
            pushDriverLocation(ui, false);
        }, 5000);
    }

    async function pushDriverLocation(ui, force) {
        if (!appState.driver.tripActive || !appState.db || !appState.driver.busId) return;
        if (!appState.driver.latestPosition) return;

        const now = Date.now();
        if (!force && now - appState.driver.lastPushAt < 4900) return;

        appState.driver.lastPushAt = now;

        const payload = {
            location: {
                lat: appState.driver.latestPosition.lat,
                lng: appState.driver.latestPosition.lng,
                timestamp: now
            },
            lat: appState.driver.latestPosition.lat,
            lng: appState.driver.latestPosition.lng,
            lastUpdated: now,
            timestamp: now,
            status: "Active",
            busNumber: appState.driver.busNumber || appState.driver.busId,
            driverName: appState.driver.driverName || "Driver"
        };

        try {
            await appState.db.ref(`buses/${appState.driver.busId}`).update(payload);
            ui.lastSyncText.textContent = `Last Sync: ${formatTimestamp(now)}`;
        } catch (error) {
            setMessage(ui.statusMessage, `Failed to sync location: ${error.message}`, "error");
        }
    }

    async function endTrip(ui) {
        if (!appState.driver.busId || !appState.driver.tripActive) {
            setMessage(ui.statusMessage, "Trip is already inactive.", "info");
            return;
        }

        if (appState.driver.watchId !== null) {
            navigator.geolocation.clearWatch(appState.driver.watchId);
            appState.driver.watchId = null;
        }

        if (appState.driver.pushIntervalId) {
            window.clearInterval(appState.driver.pushIntervalId);
            appState.driver.pushIntervalId = null;
        }

        appState.driver.tripActive = false;

        const now = Date.now();

        try {
            await appState.db.ref(`buses/${appState.driver.busId}`).update({
                status: "Inactive",
                lastUpdated: now,
                timestamp: now,
                trip: {
                    state: "Ended",
                    endedAt: now
                }
            });

            ui.tripState.textContent = "Inactive";
            setDriverControlState(ui, true, false);
            setMessage(ui.statusMessage, "Trip ended and bus marked Inactive.", "success");
        } catch (error) {
            setMessage(ui.statusMessage, `Failed to end trip: ${error.message}`, "error");
        }
    }

    async function sendStatusAlert(type, ui) {
        if (!appState.driver.busId || !appState.db) {
            setMessage(ui.statusMessage, "Login required before sending alerts.", "warn");
            return;
        }

        const busId = appState.driver.busId;
        const statusType = type;
        const busStatus = statusType === "Traffic Jam" ? "Delayed" : "Breakdown";
        const timestamp = Date.now();

        const payload = {
            busId,
            busNumber: appState.driver.busNumber || busId,
            driverName: appState.driver.driverName || "Driver",
            type: statusType,
            message: `${statusType} reported by ${appState.driver.driverName || busId}`,
            timestamp,
            acknowledged: false
        };

        try {
            await appState.db.ref(`alerts/${busId}`).push(payload);
            await appState.db.ref(`busAlerts/${busId}`).set(payload);
            await appState.db.ref(`buses/${busId}`).update({
                status: busStatus,
                statusReport: payload,
                lastUpdated: timestamp,
                timestamp
            });

            ui.alertState.textContent = `Alert Status: ${statusType} @ ${formatTimestamp(timestamp)}`;
            setMessage(ui.statusMessage, `${statusType} alert sent successfully.`, "success");

            if (navigator.vibrate) {
                navigator.vibrate([80, 50, 80]);
            }
        } catch (error) {
            setMessage(ui.statusMessage, `Alert failed: ${error.message}`, "error");
        }
    }

    // ----------------------- ADMIN MODULE -----------------------

    function initAdminModule() {
        const ui = {
            authPanel: document.getElementById("admin-auth-panel"),
            loginForm: document.getElementById("admin-login-form"),
            authMessage: document.getElementById("admin-auth-message"),
            adminNameInput: document.getElementById("admin-name"),
            adminIdInput: document.getElementById("admin-id"),
            adminPasswordInput: document.getElementById("admin-password"),
            dashboard: document.getElementById("admin-dashboard"),
            logoutBtn: document.getElementById("admin-logout-btn"),

            busSelector: document.getElementById("bus-selector"),
            selectedBusInfo: document.getElementById("selected-bus-info"),

            totalBuses: document.getElementById("stat-total-buses"),
            activeBuses: document.getElementById("stat-active-buses"),
            delayedBuses: document.getElementById("stat-delayed-buses"),

            driverForm: document.getElementById("driver-form"),
            driverDeleteBtn: document.getElementById("driver-delete-btn"),
            driverMessage: document.getElementById("driver-message"),
            driverBusIdInput: document.getElementById("driver-bus-id"),
            driverNameInput: document.getElementById("driver-name"),
            driverPhoneInput: document.getElementById("driver-phone"),
            driverPasswordInput: document.getElementById("driver-password"),
            driverPhotoInput: document.getElementById("driver-photo"),

            routeForm: document.getElementById("route-form"),
            routeDeleteBtn: document.getElementById("route-delete-btn"),
            routeMessage: document.getElementById("route-message"),
            routeBusId: document.getElementById("route-bus-id"),
            routeName: document.getElementById("route-name"),
            routeStops: document.getElementById("route-stops"),

            driversBody: document.getElementById("drivers-info-body"),
            logsBody: document.getElementById("system-logs-body")
        };

        ui.loginForm?.addEventListener("submit", (event) => handleAdminLogin(event, ui));
        ui.busSelector?.addEventListener("change", (event) => handleBusSelection(event, ui));
        ui.logoutBtn?.addEventListener("click", () => handleAdminLogout(ui));
    }

    function isAdminCredentialMatch(expected, actual, caseSensitive = false) {
        const expectedValue = String(expected || "").trim();
        const actualValue = String(actual || "").trim();

        if (caseSensitive) {
            return expectedValue === actualValue;
        }

        return expectedValue.toLowerCase() === actualValue.toLowerCase();
    }

    function handleAdminLogin(event, ui) {
        event.preventDefault();

        const name = ui.adminNameInput?.value.trim();
        const id = ui.adminIdInput?.value.trim();
        const password = ui.adminPasswordInput?.value || "";

        if (!name || !id || !password) {
            setMessage(ui.authMessage, "Admin name, ID, and password are required.", "warn");
            return;
        }

        const credentials = getAdminCredentials();

        const isValid =
            isAdminCredentialMatch(credentials.name, name, false) &&
            isAdminCredentialMatch(credentials.id, id, false) &&
            isAdminCredentialMatch(credentials.password, password, true);

        if (!isValid) {
            setMessage(ui.authMessage, "Invalid admin credentials.", "error");
            return;
        }

        setMessage(ui.authMessage, "Login successful. Opening dashboard...", "success");
        ui.authPanel?.classList.add("hidden");
        ui.dashboard?.classList.remove("hidden");
        ui.logoutBtn?.classList.remove("hidden");

        bootstrapAdminDashboard(ui);
    }

    function handleAdminLogout(ui) {
        // navigate back to homepage and reset state
        ui.logoutBtn?.classList.add("hidden");
        if (appState.db && appState.admin.busFeedBound) {
            appState.db.ref("buses").off();
            appState.admin.busFeedBound = false;
        }
        // clear any admin fields
        if (ui.adminNameInput) ui.adminNameInput.value = "";
        if (ui.adminIdInput) ui.adminIdInput.value = "";
        if (ui.adminPasswordInput) ui.adminPasswordInput.value = "";
        window.location.href = "./index.html";
    }
    function bootstrapAdminDashboard(ui) {
        if (appState.admin.initialized) return;

        const { db, error } = initDatabase();
        appState.db = db;

        if (error) {
            setMessage(ui.busRouteMessage, error, "error");
            return;
        }

        initAdminMap();
        bindAdminEvents(ui);
        subscribeAdminBusFeed(ui);

        appState.admin.initialized = true;
    }

    function initAdminMap() {
        if (typeof L === "undefined") return;

        const mapElement = document.getElementById("admin-live-map");
        if (!mapElement) return;

        appState.admin.map = L.map("admin-live-map", {
            zoomControl: true,
            minZoom: 10,
            maxZoom: 19
        }).setView(SOLAPUR_CENTER, 12);

        L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
            attribution: "&copy; OpenStreetMap contributors",
            maxZoom: 19
        }).addTo(appState.admin.map);
    }

    function bindAdminEvents(ui) {
        ui.busRouteForm?.addEventListener("submit", (event) => upsertBusRouteRecord(event, ui));
        ui.busRouteDeleteBtn?.addEventListener("click", () => deleteBusRouteRecord(ui));

        ui.driverForm?.addEventListener("submit", (event) => upsertDriverRecord(event, ui));
        ui.driverDeleteBtn?.addEventListener("click", () => deleteDriverRecord(ui));

        ui.busRouteIdInput?.addEventListener("blur", () => {
            const busId = ui.busRouteIdInput.value.trim();
            if (!busId) return;
            populateBusRouteFormFromCache(busId, ui);
        });

        ui.driverBusIdInput?.addEventListener("blur", () => {
            const busId = ui.driverBusIdInput.value.trim();
            if (!busId) return;
            populateDriverFormFromCache(busId, ui);
        });
    }

    function subscribeAdminBusFeed(ui) {
        if (appState.admin.busFeedBound) return;

        appState.db.ref("buses").on("value", (snapshot) => {
            appState.admin.busesCache = snapshot.val() || {};
            renderFleetStats(ui);
            renderLiveMarkers();
            renderBusSelector(ui);
            updateSelectedBusInfo(ui);
            renderDriversInfo(ui);
            renderSystemLogs(ui);
        });

        appState.admin.busFeedBound = true;
    }

    function renderBusSelector(ui) {
        if (!ui.busSelector) return;

        const buses = appState.admin.busesCache;
        const busIds = Object.keys(buses).sort();
        const currentValue = ui.busSelector.value;

        const options = busIds.map((busId) => {
            const bus = buses[busId] || {};
            const busNumber = bus.busNumber || busId;
            const driverName = bus.driver?.name || bus.driverName || "Not assigned";
            const status = sanitizeStatus(bus.status);
            const label = `${busNumber} (${driverName}) - ${status}`;

            return `<option value="${busId}">${label}</option>`;
        }).join("");

        ui.busSelector.innerHTML = `<option value="">-- All Buses --</option>${options}`;

        if (currentValue && busIds.includes(currentValue)) {
            ui.busSelector.value = currentValue;
        }
    }

    function handleBusSelection(event, ui) {
        const busId = event.target.value;
        appState.admin.selectedBusId = busId || null;
        updateSelectedBusInfo(ui);

        if (busId && appState.admin.map) {
            const bus = appState.admin.busesCache[busId];
            const location = extractBusLocation(bus);

            if (location) {
                appState.admin.map.setView([location.lat, location.lng], 15);

                const marker = appState.admin.markers.get(busId);
                if (marker) {
                    marker.openPopup();
                }
            }
        }
    }

    function updateSelectedBusInfo(ui) {
        if (!ui.selectedBusInfo) return;

        const busId = appState.admin.selectedBusId;

        if (!busId) {
            ui.selectedBusInfo.innerHTML = `
                <div>Bus: <strong>--</strong></div>
                <div>Driver: <strong>--</strong></div>
                <div>Latitude: <strong>--</strong></div>
                <div>Longitude: <strong>--</strong></div>
                <div>Last Updated: <strong>--</strong></div>
            `;
            return;
        }

        const bus = appState.admin.busesCache[busId];
        if (!bus) {
            ui.selectedBusInfo.innerHTML = `
                <div>Bus: <strong>${busId}</strong></div>
                <div>Driver: <strong>--</strong></div>
                <div>Latitude: <strong>--</strong></div>
                <div>Longitude: <strong>--</strong></div>
                <div>Last Updated: <strong>--</strong></div>
            `;
            return;
        }

        const location = extractBusLocation(bus);
        const busNumber = bus.busNumber || busId;
        const driverName = bus.driver?.name || bus.driverName || "--";
        const latitude = location ? location.lat.toFixed(6) : "--";
        const longitude = location ? location.lng.toFixed(6) : "--";
        const lastUpdated = formatTimestamp(Number(bus.lastUpdated || bus.location?.timestamp || 0));

        ui.selectedBusInfo.innerHTML = `
            <div>Bus: <strong>${busNumber}</strong></div>
            <div>Driver: <strong>${driverName}</strong></div>
            <div>Latitude: <strong>${latitude}</strong></div>
            <div>Longitude: <strong>${longitude}</strong></div>
            <div>Last Updated: <strong>${lastUpdated}</strong></div>
        `;
    }

    function renderFleetStats(ui) {
        const buses = appState.admin.busesCache;
        const entries = Object.entries(buses);

        const total = entries.length;
        let active = 0;
        let delayed = 0;

        entries.forEach(([, bus]) => {
            const status = sanitizeStatus(bus?.status).toLowerCase();
            if (status === "active") active += 1;
            if (status === "delayed" || status === "breakdown" || status === "traffic jam") {
                delayed += 1;
            }
        });

        if (ui.totalBuses) ui.totalBuses.textContent = String(total);
        if (ui.activeBuses) ui.activeBuses.textContent = String(active);
        if (ui.delayedBuses) ui.delayedBuses.textContent = String(delayed);
    }

    function renderLiveMarkers() {
        const map = appState.admin.map;
        if (!map) return;

        const markerMap = appState.admin.markers;
        const nextMarkerBusIds = new Set();
        const markerPoints = [];

        Object.entries(appState.admin.busesCache).forEach(([busId, bus]) => {
            const status = sanitizeStatus(bus?.status);
            const location = extractBusLocation(bus);

            if (!location || !isActiveBusStatus(status)) {
                return;
            }

            const busNumber = bus.busNumber || busId;
            const driverName = bus.driver?.name || bus.driverName || "Not assigned";
            const routeName = bus.routeName || "Route not set";
            const popupHtml = `<strong>${busNumber}</strong><br>Driver: ${driverName}<br>Route: ${routeName}<br>Status: ${status}`;

            if (markerMap.has(busId)) {
                const marker = markerMap.get(busId);
                marker.setLatLng([location.lat, location.lng]);
                marker.setPopupContent(popupHtml);
            } else {
                const marker = L.marker([location.lat, location.lng], { icon: busIcon }).addTo(map);
                marker.bindPopup(popupHtml);
                markerMap.set(busId, marker);
            }

            nextMarkerBusIds.add(busId);
            markerPoints.push([location.lat, location.lng]);
        });

        markerMap.forEach((marker, busId) => {
            if (!nextMarkerBusIds.has(busId)) {
                map.removeLayer(marker);
                markerMap.delete(busId);
            }
        });

        if (!appState.admin.hasFittedBounds && markerPoints.length > 1) {
            appState.admin.hasFittedBounds = true;
            map.fitBounds(markerPoints, { padding: [28, 28] });
        }
    }

    function renderDriversInfo(ui) {
        const body = ui.driversBody;
        if (!body) return;

        const buses = appState.admin.busesCache;
        const ids = Object.keys(buses).sort();

        if (!ids.length) {
            body.innerHTML = `<tr><td colspan="6">No bus and driver records available.</td></tr>`;
            return;
        }

        body.innerHTML = ids.map((busId) => {
            const bus = buses[busId] || {};
            const busNumber = bus.busNumber || "--";
            const routeName = bus.routeName || "--";
            const driverName = bus.driver?.name || bus.driverName || "--";
            const driverPhone = bus.driver?.phone || bus.driverPhone || "--";
            const driverPassword = bus.driver?.password || bus.driverPassword || "--";

            return `
                <tr>
                    <td>${busId}</td>
                    <td>${busNumber}</td>
                    <td>${routeName}</td>
                    <td>${driverName}</td>
                    <td>${driverPhone}</td>
                    <td>${driverPassword}</td>
                </tr>
            `;
        }).join("");
    }

    function renderSystemLogs(ui) {
        const body = ui.logsBody;
        if (!body) return;

        const buses = appState.admin.busesCache;
        const ids = Object.keys(buses).sort();

        if (!ids.length) {
            body.innerHTML = `<tr><td colspan="5">No bus records available.</td></tr>`;
            return;
        }

        const now = Date.now();

        body.innerHTML = ids.map((busId) => {
            const bus = buses[busId] || {};
            const busNumber = bus.busNumber || "--";
            const driverName = bus.driver?.name || bus.driverName || "--";
            const lastUpdated = Number(bus.lastUpdated || bus.location?.timestamp || 0);

            let status = sanitizeStatus(bus.status);
            if (lastUpdated > 0 && now - lastUpdated > OFFLINE_THRESHOLD_MS && isActiveBusStatus(status)) {
                status = "Offline";
            }

            return `
                <tr>
                    <td>${busId}</td>
                    <td>${busNumber}</td>
                    <td>${driverName}</td>
                    <td><span class="status-chip ${statusClass(status)}">${status}</span></td>
                    <td>${formatTimestamp(lastUpdated)}</td>
                </tr>
            `;
        }).join("");
    }

    function populateBusRouteFormFromCache(busId, ui) {
        const bus = appState.admin.busesCache[busId];

        if (!bus) {
            setMessage(ui.busRouteMessage, "Bus ID not found. Enter details to create a new one.", "warn");
            return;
        }

        ui.busRouteNumberInput.value = bus.busNumber || "";
        ui.busRouteNameInput.value = bus.routeName || "";

        // Load route stops if available
        if (bus.routeStops && Array.isArray(bus.routeStops)) {
            const stopNames = bus.routeStops.map(stop => stop.name || stop).join('\n');
            ui.busRouteStopsInput.value = stopNames;
        } else {
            ui.busRouteStopsInput.value = "";
        }

        setMessage(ui.busRouteMessage, "Loaded existing bus and route details for edit.", "info");
    }

    async function upsertBusRouteRecord(event, ui) {
        event.preventDefault();

        if (!appState.db) {
            setMessage(ui.busRouteMessage, "Local database unavailable. Cannot save records.", "error");
            return;
        }

        const busId = ui.busRouteIdInput.value.trim();
        const busNumber = ui.busRouteNumberInput.value.trim();
        const routeName = ui.busRouteNameInput.value.trim();

        if (!busId || !busNumber || !routeName) {
            setMessage(ui.busRouteMessage, "Bus ID, Bus Number, and Route Name are required.", "warn");
            return;
        }

        let stopNames;

        try {
            stopNames = parseStopNames(ui.busRouteStopsInput.value);
        } catch (error) {
            setMessage(ui.busRouteMessage, error.message, "error");
            return;
        }

        const existing = appState.admin.busesCache[busId] || {};
        const now = Date.now();

        const { points: routePoints, stops: routeStops } = generateRouteGeometry(busId, stopNames);
        const routeId = buildRouteId(routeName, busId);

        const busPayload = {
            busNumber,
            routeId,
            routeName,
            routeCoordinates: routePoints,
            routeStops,
            routeUpdatedAt: now,
            status: existing.status || "Inactive",
            updatedAt: now,
            lastUpdated: existing.lastUpdated || now
        };

        const routePayload = {
            busId,
            routeId,
            routeName,
            points: routePoints,
            stops: routeStops,
            updatedAt: now
        };

        try {
            await Promise.all([
                appState.db.ref(`buses/${busId}`).update(busPayload),
                appState.db.ref(`routes/${busId}`).set(routePayload)
            ]);
            setMessage(ui.busRouteMessage, `Bus ${busId} and route saved successfully with ${routeStops.length} stops.`, "success");
        } catch (error) {
            setMessage(ui.busRouteMessage, `Save failed: ${error.message}`, "error");
        }
    }

    async function deleteBusRouteRecord(ui) {
        if (!appState.db) {
            setMessage(ui.busRouteMessage, "Local database unavailable. Cannot delete.", "error");
            return;
        }

        const busId = ui.busRouteIdInput.value.trim();
        if (!busId) {
            setMessage(ui.busRouteMessage, "Enter Bus ID to delete.", "warn");
            return;
        }

        const proceed = window.confirm(`Delete bus ${busId} and related route data?`);
        if (!proceed) return;

        try {
            await Promise.all([
                appState.db.ref(`buses/${busId}`).remove(),
                appState.db.ref(`routes/${busId}`).remove()
            ]);

            setMessage(ui.busRouteMessage, `Bus ${busId} and route deleted.`, "success");
            ui.busRouteForm.reset();
        } catch (error) {
            setMessage(ui.busRouteMessage, `Delete failed: ${error.message}`, "error");
        }
    }



    async function upsertDriverRecord(event, ui) {
        event.preventDefault();

        if (!appState.db) {
            setMessage(ui.driverMessage, "Local database unavailable. Cannot save records.", "error");
            return;
        }

        const busId = ui.driverBusIdInput.value.trim();
        const driverName = ui.driverNameInput.value.trim();
        const driverPhone = ui.driverPhoneInput.value.trim();
        const driverPassword = ui.driverPasswordInput.value.trim();
        const driverPhoto = ui.driverPhotoInput.value.trim();

        if (!busId || !driverName || !driverPhone || !driverPassword) {
            setMessage(ui.driverMessage, "Bus ID, Driver Name, Driver Phone, and Driver Password are required.", "warn");
            return;
        }

        const existing = appState.admin.busesCache[busId] || {};
        const now = Date.now();

        const driverPayload = {
            driver: {
                name: driverName,
                phone: driverPhone,
                password: driverPassword,
                photoUrl: driverPhoto || existing.driver?.photoUrl || ""
            },
            driverName,
            driverPhone,
            driverPassword,
            driverPhoto: driverPhoto || existing.driverPhoto || "",
            updatedAt: now,
            lastUpdated: existing.lastUpdated || now
        };

        try {
            await appState.db.ref(`buses/${busId}`).update(driverPayload);
            setMessage(ui.driverMessage, `Driver for bus ${busId} saved successfully.`, "success");
        } catch (error) {
            setMessage(ui.driverMessage, `Save failed: ${error.message}`, "error");
        }
    }

    async function deleteDriverRecord(ui) {
        if (!appState.db) {
            setMessage(ui.driverMessage, "Local database unavailable. Cannot delete.", "error");
            return;
        }

        const busId = ui.driverBusIdInput.value.trim();
        if (!busId) {
            setMessage(ui.driverMessage, "Enter Bus ID to delete driver.", "warn");
            return;
        }

        const proceed = window.confirm(`Remove driver from bus ${busId}?`);
        if (!proceed) return;

        try {
            await appState.db.ref(`buses/${busId}`).update({
                driver: null,
                driverName: null,
                driverPhone: null,
                driverPassword: null,
                driverPhoto: null,
                updatedAt: Date.now()
            });
            setMessage(ui.driverMessage, `Driver removed from bus ${busId}.`, "success");
            ui.driverForm.reset();
        } catch (error) {
            setMessage(ui.driverMessage, `Delete failed: ${error.message}`, "error");
        }
    }



    function populateDriverFormFromCache(busId, ui) {
        const bus = appState.admin.busesCache[busId];

        if (!bus) {
            setMessage(ui.driverMessage, "Bus ID not found. Assign driver to an existing bus.", "warn");
            return;
        }

        ui.driverNameInput.value = bus.driver?.name || bus.driverName || "";
        ui.driverPhoneInput.value = bus.driver?.phone || bus.driverPhone || "";
        ui.driverPasswordInput.value = bus.driver?.password || bus.driverPassword || "";
        ui.driverPhotoInput.value = bus.driver?.photoUrl || bus.driverPhoto || "";

        setMessage(ui.driverMessage, "Loaded existing driver details for edit.", "info");
    }

    function parseStopNames(rawText) {
        const names = String(rawText || "")
            .split(/\r?\n|,/)
            .map((item) => item.trim())
            .filter(Boolean);

        if (names.length < 2) {
            throw new Error("Enter at least 2 stop names.");
        }

        return names;
    }

    function hashText(text) {
        let hash = 0;
        const source = String(text || "");
        for (let index = 0; index < source.length; index += 1) {
            hash = ((hash * 31) + source.charCodeAt(index)) >>> 0;
        }
        return hash;
    }

    function generateRouteGeometry(busId, stopNames) {
        const hash = hashText(busId);
        const baseLat = SOLAPUR_CENTER[0] + (((hash % 17) - 8) * 0.0015);
        const baseLng = SOLAPUR_CENTER[1] + ((((Math.floor(hash / 17)) % 17) - 8) * 0.0015);

        const stops = stopNames.map((name, index) => {
            const progress = stopNames.length === 1 ? 0 : index / (stopNames.length - 1);
            const curve = Math.sin(index + (hash % 11)) * 0.0012;

            const lat = Number((baseLat + (progress * 0.026) + curve).toFixed(6));
            const lng = Number((baseLng + (progress * 0.022) - curve).toFixed(6));

            return { name, lat, lng };
        });

        const points = stops.map((stop) => ({ lat: stop.lat, lng: stop.lng }));
        if (points.length < 2) {
            points.push({
                lat: Number((points[0].lat + 0.004).toFixed(6)),
                lng: Number((points[0].lng + 0.004).toFixed(6))
            });
        }

        return { points, stops };
    }

    function buildRouteId(routeName, busId) {
        const normalized = String(routeName || "")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");

        return normalized || String(busId || "route").toLowerCase();
    }

    async function saveRouteAssignment(event, ui) {
        event.preventDefault();

        if (!appState.db) {
            setMessage(ui.routeMessage, "Local database unavailable. Cannot save routes.", "error");
            return;
        }

        const busId = ui.routeBusId.value.trim();
        const routeName = ui.routeName.value.trim();

        if (!busId) {
            setMessage(ui.routeMessage, "Bus ID is required for route assignment.", "warn");
            return;
        }

        if (!routeName) {
            setMessage(ui.routeMessage, "Route name is required.", "warn");
            return;
        }

        let stopNames;

        try {
            stopNames = parseStopNames(ui.routeStops.value);
        } catch (error) {
            setMessage(ui.routeMessage, error.message, "error");
            return;
        }

        const { points: routePoints, stops: routeStops } = generateRouteGeometry(busId, stopNames);

        const timestamp = Date.now();
        const routeId = buildRouteId(routeName, busId);

        try {
            await appState.db.ref(`routes/${busId}`).set({
                busId,
                routeId,
                routeName,
                points: routePoints,
                stops: routeStops,
                updatedAt: timestamp
            });

            await appState.db.ref(`buses/${busId}`).update({
                routeId,
                routeName,
                routeCoordinates: routePoints,
                routeStops,
                routeUpdatedAt: timestamp
            });

            setMessage(ui.routeMessage, `Route saved for ${busId} with ${routeStops.length} stops.`, "success");
        } catch (error) {
            setMessage(ui.routeMessage, `Route save failed: ${error.message}`, "error");
        }
    }

    async function removeRouteAssignment(ui) {
        if (!appState.db) {
            setMessage(ui.routeMessage, "Local database unavailable. Cannot remove routes.", "error");
            return;
        }

        const busId = ui.routeBusId.value.trim();

        if (!busId) {
            setMessage(ui.routeMessage, "Enter Bus ID to remove route.", "warn");
            return;
        }

        const proceed = window.confirm(`Remove route assignment for ${busId}?`);
        if (!proceed) return;

        try {
            await appState.db.ref(`routes/${busId}`).remove();
            await appState.db.ref(`buses/${busId}`).update({
                routeId: "",
                routeName: "",
                routeCoordinates: [],
                routeStops: [],
                routeUpdatedAt: Date.now()
            });

            setMessage(ui.routeMessage, `Route removed for ${busId}.`, "success");
        } catch (error) {
            setMessage(ui.routeMessage, `Route removal failed: ${error.message}`, "error");
        }
    }

    // ----------------------- INIT -----------------------

    if (page === "driver") {
        initDriverModule();
    }

    if (page === "admin") {
        initAdminModule();
    }
})();
