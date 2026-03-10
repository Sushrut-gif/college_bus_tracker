const STORAGE_KEY = "college_bus_tracker_local_db_v1";

function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepClone(value) {
    if (value === undefined) {
        return undefined;
    }

    if (typeof structuredClone === "function") {
        return structuredClone(value);
    }

    return JSON.parse(JSON.stringify(value));
}

function splitPath(path) {
    return String(path || "")
        .split("/")
        .map((part) => part.trim())
        .filter(Boolean);
}

function getAtPath(root, pathParts) {
    let node = root;
    for (const part of pathParts) {
        if (!isPlainObject(node) || !(part in node)) {
            return null;
        }
        node = node[part];
    }
    return node;
}

function ensureObjectAtPath(root, pathParts) {
    if (!pathParts.length) {
        return root;
    }

    let node = root;
    for (const part of pathParts) {
        if (!isPlainObject(node[part])) {
            node[part] = {};
        }
        node = node[part];
    }
    return node;
}

function setAtPath(root, pathParts, value) {
    if (!pathParts.length) {
        return deepClone(value);
    }

    const parentPath = pathParts.slice(0, -1);
    const leafKey = pathParts[pathParts.length - 1];
    const parent = ensureObjectAtPath(root, parentPath);
    parent[leafKey] = deepClone(value);
    return root;
}

function updateAtPath(root, pathParts, patchValue) {
    if (!pathParts.length) {
        const current = isPlainObject(root) ? root : {};
        const patch = isPlainObject(patchValue) ? patchValue : {};
        return { ...current, ...deepClone(patch) };
    }

    const current = getAtPath(root, pathParts);
    const patch = isPlainObject(patchValue) ? patchValue : {};
    const next = {
        ...(isPlainObject(current) ? current : {}),
        ...deepClone(patch)
    };

    return setAtPath(root, pathParts, next);
}

function removeAtPath(root, pathParts) {
    if (!pathParts.length) {
        return {};
    }

    const parentPath = pathParts.slice(0, -1);
    const leafKey = pathParts[pathParts.length - 1];
    const parent = getAtPath(root, parentPath);

    if (isPlainObject(parent) && leafKey in parent) {
        delete parent[leafKey];
    }

    return root;
}

function snapshot(value) {
    return {
        val() {
            return deepClone(value);
        }
    };
}

function createDefaultStore() {
    const now = Date.now();
    const routes = {
        BUS_101: {
            busId: "BUS_101",
            routeId: "railway-station-campus",
            routeName: "Railway Station - Campus",
            points: [
                { lat: 17.6712, lng: 75.9103 },
                { lat: 17.6765, lng: 75.9155 },
                { lat: 17.6838, lng: 75.9228 },
                { lat: 17.6912, lng: 75.9342 }
            ],
            stops: [
                { name: "Railway Station", lat: 17.6712, lng: 75.9103 },
                { name: "Sidheshwar Temple", lat: 17.6765, lng: 75.9155 },
                { name: "Seven Hills", lat: 17.6838, lng: 75.9228 },
                { name: "College Main Gate", lat: 17.6912, lng: 75.9342 }
            ],
            updatedAt: now
        },
        BUS_102: {
            busId: "BUS_102",
            routeId: "hotgi-road-campus",
            routeName: "Hotgi Road - Campus",
            points: [
                { lat: 17.6404, lng: 75.8827 },
                { lat: 17.6509, lng: 75.8921 },
                { lat: 17.6631, lng: 75.9053 },
                { lat: 17.6885, lng: 75.9317 }
            ],
            stops: [
                { name: "Hotgi Road Chowk", lat: 17.6404, lng: 75.8827 },
                { name: "Jodbasavanna", lat: 17.6509, lng: 75.8921 },
                { name: "Bus Stand", lat: 17.6631, lng: 75.9053 },
                { name: "College Main Gate", lat: 17.6885, lng: 75.9317 }
            ],
            updatedAt: now
        },
        BUS_103: {
            busId: "BUS_103",
            routeId: "jule-solapur-campus",
            routeName: "Jule Solapur - Campus",
            points: [
                { lat: 17.6316, lng: 75.9211 },
                { lat: 17.6452, lng: 75.9256 },
                { lat: 17.6628, lng: 75.9294 },
                { lat: 17.6889, lng: 75.9336 }
            ],
            stops: [
                { name: "Jule Solapur", lat: 17.6316, lng: 75.9211 },
                { name: "Water Tank", lat: 17.6452, lng: 75.9256 },
                { name: "Collector Office", lat: 17.6628, lng: 75.9294 },
                { name: "College Main Gate", lat: 17.6889, lng: 75.9336 }
            ],
            updatedAt: now
        }
    };

    return {
        buses: {
            BUS_101: {
                busNumber: "MH-13-BT-1010",
                driverName: "Ramesh Patil",
                driverPhone: "+91 9876543210",
                driver: {
                    name: "Ramesh Patil",
                    phone: "+91 9876543210",
                    password: "Ramesh@123",
                    photoUrl: ""
                },
                routeId: routes.BUS_101.routeId,
                routeName: routes.BUS_101.routeName,
                routeCoordinates: routes.BUS_101.points,
                routeStops: routes.BUS_101.stops,
                status: "Inactive",
                location: { lat: 17.6765, lng: 75.9155, timestamp: now },
                lat: 17.6765,
                lng: 75.9155,
                lastUpdated: now,
                updatedAt: now
            },
            BUS_102: {
                busNumber: "MH-13-BT-1020",
                driverName: "Santosh Kale",
                driverPhone: "+91 9988776655",
                driver: {
                    name: "Santosh Kale",
                    phone: "+91 9988776655",
                    password: "Santosh@123",
                    photoUrl: ""
                },
                routeId: routes.BUS_102.routeId,
                routeName: routes.BUS_102.routeName,
                routeCoordinates: routes.BUS_102.points,
                routeStops: routes.BUS_102.stops,
                status: "Inactive",
                location: { lat: 17.6509, lng: 75.8921, timestamp: now },
                lat: 17.6509,
                lng: 75.8921,
                lastUpdated: now,
                updatedAt: now
            },
            BUS_103: {
                busNumber: "MH-13-BT-1030",
                driverName: "Mahesh Pawar",
                driverPhone: "+91 9090909090",
                driver: {
                    name: "Mahesh Pawar",
                    phone: "+91 9090909090",
                    password: "Mahesh@123",
                    photoUrl: ""
                },
                routeId: routes.BUS_103.routeId,
                routeName: routes.BUS_103.routeName,
                routeCoordinates: routes.BUS_103.points,
                routeStops: routes.BUS_103.stops,
                status: "Inactive",
                location: { lat: 17.6452, lng: 75.9256, timestamp: now },
                lat: 17.6452,
                lng: 75.9256,
                lastUpdated: now,
                updatedAt: now
            }
        },
        routes,
        busAlerts: {},
        alerts: {}
    };
}

function normalizeStoreShape(store) {
    const normalized = isPlainObject(store) ? store : {};
    if (!isPlainObject(normalized.buses)) normalized.buses = {};
    if (!isPlainObject(normalized.routes)) normalized.routes = {};
    if (!isPlainObject(normalized.busAlerts)) normalized.busAlerts = {};
    if (!isPlainObject(normalized.alerts)) normalized.alerts = {};
    return normalized;
}

function readStoreFromLocalStorage() {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    try {
        return normalizeStoreShape(JSON.parse(raw));
    } catch (error) {
        return null;
    }
}

function writeStoreToLocalStorage(store) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

let cache = null;
let isStorageListenerBound = false;
const subscribers = new Map();

function notifySubscribers() {
    subscribers.forEach((callbacks, path) => {
        const value = getAtPath(cache, splitPath(path));
        const snap = snapshot(value);
        callbacks.forEach((callback) => {
            try {
                callback(snap);
            } catch (error) {
                console.error("Local DB subscriber callback failed:", error);
            }
        });
    });
}

function bindStorageListener() {
    if (isStorageListenerBound) return;
    isStorageListenerBound = true;

    window.addEventListener("storage", (event) => {
        if (event.key !== STORAGE_KEY) return;
        const nextStore = readStoreFromLocalStorage();
        cache = nextStore || createDefaultStore();
        if (!nextStore) {
            writeStoreToLocalStorage(cache);
        }
        notifySubscribers();
    });
}

function ensureCacheLoaded() {
    if (cache) return;

    const existing = readStoreFromLocalStorage();
    cache = existing || createDefaultStore();
    writeStoreToLocalStorage(cache);
}

function addSubscriber(path, callback) {
    if (!subscribers.has(path)) {
        subscribers.set(path, new Set());
    }
    subscribers.get(path).add(callback);
}

function removeSubscriber(path, callback) {
    if (!subscribers.has(path)) return;

    if (typeof callback === "function") {
        subscribers.get(path).delete(callback);
    } else {
        subscribers.get(path).clear();
    }

    if (subscribers.get(path).size === 0) {
        subscribers.delete(path);
    }
}

function persistAndNotify() {
    writeStoreToLocalStorage(cache);
    notifySubscribers();
}

function createRef(path) {
    const safePath = String(path || "").trim();
    const parts = splitPath(safePath);

    return {
        once(event) {
            if (event !== "value") {
                return Promise.reject(new Error(`Unsupported event type: ${event}`));
            }

            const value = getAtPath(cache, parts);
            return Promise.resolve(snapshot(value));
        },

        on(event, callback) {
            if (event !== "value" || typeof callback !== "function") return;

            addSubscriber(safePath, callback);
            callback(snapshot(getAtPath(cache, parts)));
        },

        off(event, callback) {
            if (event !== "value") return;
            removeSubscriber(safePath, callback);
        },

        async set(value) {
            cache = setAtPath(cache, parts, value);
            cache = normalizeStoreShape(cache);
            persistAndNotify();
            return deepClone(value);
        },

        async update(value) {
            cache = updateAtPath(cache, parts, value);
            cache = normalizeStoreShape(cache);
            persistAndNotify();
            return deepClone(getAtPath(cache, parts));
        },

        async remove() {
            cache = removeAtPath(cache, parts);
            cache = normalizeStoreShape(cache);
            persistAndNotify();
        },

        async push(value) {
            const container = ensureObjectAtPath(cache, parts);
            const key = `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
            container[key] = deepClone(value);
            cache = normalizeStoreShape(cache);
            persistAndNotify();
            return { key };
        }
    };
}

export function initializeLocalDatabase() {
    try {
        ensureCacheLoaded();
        bindStorageListener();

        return {
            db: {
                ref(path) {
                    return createRef(path);
                },
                resetCache() {
                    cache = null;
                    ensureCacheLoaded();
                }
            },
            error: null
        };
    } catch (error) {
        return {
            db: null,
            error: `Local database unavailable: ${error.message}`
        };
    }
}
