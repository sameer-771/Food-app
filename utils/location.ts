export interface Coordinates {
  lat: number;
  lng: number;
}

export interface LocationSuggestion {
  display_name: string;
  lat: string;
  lon: string;
  place_id: number;
}

export const CHENNAI_CENTER: Coordinates = {
  lat: 13.0827,
  lng: 80.2707,
};

const CHENNAI_BOUNDS = {
  minLat: 12.6,
  maxLat: 13.45,
  minLng: 79.95,
  maxLng: 80.45,
};

export const isWithinChennaiBounds = (coords: Coordinates): boolean => (
  Number.isFinite(coords.lat)
  && Number.isFinite(coords.lng)
  && coords.lat >= CHENNAI_BOUNDS.minLat
  && coords.lat <= CHENNAI_BOUNDS.maxLat
  && coords.lng >= CHENNAI_BOUNDS.minLng
  && coords.lng <= CHENNAI_BOUNDS.maxLng
);

const CHENNAI_VIEWBOX = `${CHENNAI_BOUNDS.minLng},${CHENNAI_BOUNDS.maxLat},${CHENNAI_BOUNDS.maxLng},${CHENNAI_BOUNDS.minLat}`;

const isSuggestionInChennai = (suggestion: LocationSuggestion): boolean => {
  const lat = Number.parseFloat(suggestion.lat);
  const lon = Number.parseFloat(suggestion.lon);

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return false;
  }

  return (
    lat >= CHENNAI_BOUNDS.minLat
    && lat <= CHENNAI_BOUNDS.maxLat
    && lon >= CHENNAI_BOUNDS.minLng
    && lon <= CHENNAI_BOUNDS.maxLng
  );
};

const splitSearchTokens = (value: string): string[] => (
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
);

const rankSuggestion = (query: string, suggestion: LocationSuggestion): number => {
  const normalizedQuery = query.toLowerCase().trim();
  if (!normalizedQuery) {
    return 999;
  }

  const primary = suggestion.display_name.split(',')[0]?.trim().toLowerCase() || '';
  const full = suggestion.display_name.toLowerCase();
  const primaryTokens = splitSearchTokens(primary);
  const fullTokens = splitSearchTokens(full);

  if (primary.startsWith(normalizedQuery)) return 0;
  if (primaryTokens.some((token) => token.startsWith(normalizedQuery))) return 1;
  if (fullTokens.some((token) => token.startsWith(normalizedQuery))) return 2;
  if (primary.includes(normalizedQuery)) return 3;
  if (full.includes(normalizedQuery)) return 4;
  return 5;
};

const prioritizeSuggestions = (
  query: string,
  suggestions: LocationSuggestion[],
  limit: number,
): LocationSuggestion[] => {
  const chennaiSuggestions = suggestions.filter(isSuggestionInChennai);

  const scored = chennaiSuggestions.map((item, index) => ({
    item,
    index,
    score: rankSuggestion(query, item),
    nameLength: item.display_name.length,
  }));

  const strictMatches = scored
    .filter((entry) => entry.score <= 2)
    .sort((a, b) => a.score - b.score || a.nameLength - b.nameLength || a.index - b.index)
    .map((entry) => entry.item);

  if (strictMatches.length > 0) {
    return strictMatches.slice(0, limit);
  }

  return scored
    .filter((entry) => entry.score <= 4)
    .sort((a, b) => a.score - b.score || a.nameLength - b.nameLength || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.item);
};

const NOMINATIM_BASE_URL = 'https://nominatim.openstreetmap.org';
const LAST_KNOWN_LOCATION_KEY = 'sustain_last_known_location';
const FALLBACK_LOCATION: Coordinates = {
  lat: CHENNAI_CENTER.lat,
  lng: CHENNAI_CENTER.lng,
};

const GEOLOCATION_ERROR_CODES = {
  PERMISSION_DENIED: 1,
  POSITION_UNAVAILABLE: 2,
  TIMEOUT: 3,
} as const;

// ---------------------------------------------------------------------------
// In-memory GPS cache — gives instant results on repeat calls (like Google Maps)
// ---------------------------------------------------------------------------
let _gpsCacheCoords: Coordinates | null = null;
let _gpsCacheTimestamp = 0;
const GPS_CACHE_MAX_AGE_MS = 10_000; // 10 s — short so stale positions get corrected quickly

const getGpsCache = (): Coordinates | null => {
  if (_gpsCacheCoords && Date.now() - _gpsCacheTimestamp < GPS_CACHE_MAX_AGE_MS) {
    return _gpsCacheCoords;
  }
  return null;
};

const setGpsCache = (coords: Coordinates): void => {
  _gpsCacheCoords = coords;
  _gpsCacheTimestamp = Date.now();
};

class GeolocationRequestError extends Error {
  code: number;

  constructor(error: GeolocationPositionError) {
    super(error.message || 'Unable to fetch current location.');
    this.name = 'GeolocationRequestError';
    this.code = error.code;
  }
}

const isLikelySecureGeolocationContext = (): boolean => {
  if (globalThis.window === undefined) {
    return true;
  }

  if (globalThis.window.isSecureContext) {
    return true;
  }

  const host = globalThis.window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
};

const saveLastKnownLocation = (coords: Coordinates): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  try {
    localStorage.setItem(LAST_KNOWN_LOCATION_KEY, JSON.stringify(coords));
  } catch {
    // no-op
  }
};

const readLastKnownLocation = (): Coordinates | null => {
  if (typeof localStorage === 'undefined') {
    return null;
  }

  try {
    const raw = localStorage.getItem(LAST_KNOWN_LOCATION_KEY);
    if (!raw) {
      return null;
    }

    const parsed = JSON.parse(raw) as Coordinates;
    if (!Number.isFinite(parsed?.lat) || !Number.isFinite(parsed?.lng)) {
      return null;
    }

    return {
      lat: Number(parsed.lat),
      lng: Number(parsed.lng),
    };
  } catch {
    return null;
  }
};

const getLocationFallback = (): Coordinates => readLastKnownLocation() || FALLBACK_LOCATION;

const requestCurrentPosition = (requestOptions: PositionOptions): Promise<Coordinates> => (
  new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        });
      },
      (error) => {
        reject(new GeolocationRequestError(error));
      },
      requestOptions,
    );
  })
);

const mapGeolocationError = (error: { code?: number }): Error => {
  if (!isLikelySecureGeolocationContext()) {
    return new Error('GPS requires a secure page. Open this app via localhost (for example: http://localhost:3000).');
  }

  switch (error.code) {
    case GEOLOCATION_ERROR_CODES.PERMISSION_DENIED:
      return new Error('Location permission was denied. Allow location access in browser settings and try again.');
    case GEOLOCATION_ERROR_CODES.POSITION_UNAVAILABLE:
      return new Error('Location information is unavailable.');
    case GEOLOCATION_ERROR_CODES.TIMEOUT:
      return new Error('Location request timed out.');
    default:
      return new Error('Unable to fetch current location.');
  }
};

/**
 * Get the user's current GPS location — FAST and ACCURATE.
 *
 * Strategy (designed for Google Maps-like experience):
 *  1. In-memory cache from previous call — resolves in <1ms.
 *  2. HIGH-ACCURACY GPS first (timeout: 4s) — this is what Google Maps does.
 *     On phones with GPS, this resolves in 1-2s with meter-level accuracy.
 *  3. If high-accuracy times out, fall back to low-accuracy (WiFi/cell, timeout: 3s).
 *  4. If everything fails → resolve with last-known / Chennai center fallback.
 *  5. Only reject on PERMISSION_DENIED so the UI can show a clear "please allow" message.
 *
 * Key difference from before: HIGH ACCURACY runs FIRST, not last.
 * This avoids the Royapuram-vs-Ramapuram problem where low-accuracy WiFi
 * triangulation returns a position 10-15 km away from the actual location.
 */
export const getCurrentLocation = (
  options?: PositionOptions,
): Promise<Coordinates> => {
  // Instant return from in-memory cache
  const cached = getGpsCache();
  if (cached) {
    return Promise.resolve(cached);
  }

  // Fast-exit: no geolocation API
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve(getLocationFallback());
  }

  // Fast-exit: insecure context (http on non-localhost)
  if (!isLikelySecureGeolocationContext()) {
    return Promise.resolve(getLocationFallback());
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const settle = (coords: Coordinates) => {
      if (settled) return;
      settled = true;
      setGpsCache(coords);
      saveLastKnownLocation(coords);
      resolve(coords);
    };

    const fail = (error: GeolocationRequestError) => {
      if (settled) return;
      settled = true;
      reject(mapGeolocationError(error));
    };

    // Step 1: Try HIGH-ACCURACY GPS first (4s timeout)
    // On phones, this uses actual GPS hardware → precise (Ramapuram, not Royapuram)
    void requestCurrentPosition({
      enableHighAccuracy: true,
      timeout: 4_000,
      maximumAge: 10_000, // Accept positions up to 10s old
      ...options,
    })
      .then(settle)
      .catch((highAccError: GeolocationRequestError) => {
        if (settled) return;

        // If permission denied, reject immediately
        if (highAccError.code === GEOLOCATION_ERROR_CODES.PERMISSION_DENIED) {
          fail(highAccError);
          return;
        }

        // Step 2: High-accuracy failed (timeout/unavailable) → try low-accuracy
        void requestCurrentPosition({
          enableHighAccuracy: false,
          timeout: 3_000,
          maximumAge: 60_000,
        })
          .then(settle)
          .catch((lowAccError: GeolocationRequestError) => {
            if (settled) return;

            if (lowAccError.code === GEOLOCATION_ERROR_CODES.PERMISSION_DENIED) {
              fail(lowAccError);
              return;
            }

            // Everything failed → resolve with fallback so app stays usable
            settle(getLocationFallback());
          });
      });
  });
};

/**
 * Watch the user's location in real-time with HIGH ACCURACY.
 * Updates are throttled to max once every 3 seconds for performance.
 */
export const watchCurrentLocation = (
  onUpdate: (location: Coordinates) => void,
  onError?: (error: Error) => void,
  options?: PositionOptions,
): (() => void) => {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    onUpdate(getLocationFallback());
    return () => undefined;
  }

  if (!isLikelySecureGeolocationContext()) {
    onUpdate(getLocationFallback());
    return () => undefined;
  }

  let lastUpdateTime = 0;
  const MIN_UPDATE_INTERVAL_MS = 3_000; // throttle to max once every 3s (faster than before)

  const watchId = navigator.geolocation.watchPosition(
    (position) => {
      const now = Date.now();
      if (now - lastUpdateTime < MIN_UPDATE_INTERVAL_MS) {
        return; // throttle rapid-fire updates
      }
      lastUpdateTime = now;

      const coords = {
        lat: position.coords.latitude,
        lng: position.coords.longitude,
      };

      setGpsCache(coords);
      saveLastKnownLocation(coords);
      onUpdate(coords);
    },
    (error) => {
      if (error.code === GEOLOCATION_ERROR_CODES.PERMISSION_DENIED) {
        onError?.(mapGeolocationError(error));
        return;
      }

      // For timeout / position-unavailable in the watcher, silently deliver fallback
      // rather than flipping the UI to an error state.
      onUpdate(getLocationFallback());
    },
    {
      enableHighAccuracy: true,  // HIGH ACCURACY for precise location like Google Maps
      timeout: 15_000,
      maximumAge: 10_000,        // Accept positions up to 10s old
      ...options,
    },
  );

  return () => {
    navigator.geolocation.clearWatch(watchId);
  };
};

export const searchNominatimLocations = async (
  query: string,
  limit = 6,
): Promise<LocationSuggestion[]> => {
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    return [];
  }

  const params = new URLSearchParams({
    format: 'json',
    q: normalizedQuery,
    limit: String(limit),
    addressdetails: '1',
    viewbox: CHENNAI_VIEWBOX,
    bounded: '1',
  });

  const response = await fetch(`${NOMINATIM_BASE_URL}/search?${params.toString()}`, {
    headers: {
      'Accept-Language': 'en',
    },
  });

  if (!response.ok) {
    throw new Error(`Nominatim search failed: ${response.status}`);
  }

  const data = (await response.json()) as LocationSuggestion[];
  return prioritizeSuggestions(normalizedQuery, data, limit);
};

export const reverseGeocode = async (lat: number, lng: number): Promise<string> => {
  const params = new URLSearchParams({
    format: 'json',
    lat: String(lat),
    lon: String(lng),
    zoom: '18',
  });

  const response = await fetch(`${NOMINATIM_BASE_URL}/reverse?${params.toString()}`, {
    headers: {
      'Accept-Language': 'en',
    },
  });

  if (!response.ok) {
    throw new Error(`Nominatim reverse geocode failed: ${response.status}`);
  }

  const data = (await response.json()) as { display_name?: string };
  return data.display_name || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
};

export const haversineDistanceKm = (from: Coordinates, to: Coordinates): number => {
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const earthRadiusKm = 6371;

  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);

  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
};

export const formatDistanceKm = (distanceKm: number, suffix = true): string => {
  const safeDistance = Number.isFinite(distanceKm) ? Math.max(0, distanceKm) : 0;
  const text = safeDistance < 1
    ? `${Math.max(50, Math.round(safeDistance * 1000))} m`
    : `${safeDistance.toFixed(1)} km`;
  return suffix ? `${text} away` : text;
};
