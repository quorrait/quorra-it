/** Address key, camera aim, Places lookup, and Google fallback rules. The house-view function and the unit tests both use this file. */

export const HOUSE_VIEW_BUCKET = "house-views";
export const HOUSE_VIEW_MISS_LIMIT = 60;
export const HOUSE_VIEW_MISS_WINDOW_SECONDS = 60 * 60;

/**
 * v1 was the address alone and aimed the camera down the road.
 * v2 stored the street-level photo when geocoding did not place the house.
 * v3 still stored that street-level photo when geocoding returned only a geometric center.
 * v4 drew a pin on that geometric center.
 * v5 left the pin off an imprecise satellite photo.
 * v6 keys are `v6|` plus the address, so those photos are left unused.
 */
export const HOUSE_VIEW_CACHE_VERSION = "v6";

/** 16:9, same frame the app shows. Street View Static API caps the width at 640 and has no scale parameter. */
export const HOUSE_VIEW_IMAGE_SIZE = "640x360";

/** An outdoor panorama farther than this from the rooftop is not a photo of that house. */
export const STREET_VIEW_RADIUS_M = 50;

/** Second outdoor search when 50m finds nothing near an imprecise point. */
export const APPROX_STREET_RADIUS_M = 100;

/**
 * A panorama this close to the imprecise point is on the street centerline.
 * Looking at the point would aim down the road, so the camera turns toward the houses.
 */
export const STREET_CENTERLINE_M = 10;

/**
 * About 65° frames a single-family front from the curb.
 * The API default of 90° takes in the street and the neighbors.
 */
export const STREET_VIEW_FOV = 65;

/**
 * Wider than one front door, so an imprecise photo shows the nearest houses.
 * Narrower than the API default of 90°.
 */
export const APPROX_STREET_FOV = 75;

/** A few degrees up puts the door and the facade in frame instead of the pavement. */
export const STREET_VIEW_PITCH = 5;

/** One roof. Zoom 19 is the whole lot, used when the point is interpolated or only a center. */
export const ROOFTOP_SATELLITE_ZOOM = 20;
export const INTERPOLATED_SATELLITE_ZOOM = 19;

/** Written beside the jpeg when a precise point had no panorama and the satellite image, with a pin, was stored. */
export const MARKER_SATELLITE = "no street view, used satellite";
/**
 * Written beside the jpeg when the point was only a center or an approximation.
 * That photo is a street view of the nearest houses, or a satellite image with no pin.
 */
export const MARKER_APPROXIMATE = "approximate location, used satellite";
/** Written alone when Google had no picture to store. */
export const MARKER_NONE = "none";

/** Sent on the image response so the app can caption an imprecise photo. */
export const HOUSE_VIEW_PRECISION_HEADER = "X-House-View-Precision";

const MAX_ADDRESS = 200;
const TRANSIENT_METADATA = new Set(["OVER_QUERY_LIMIT", "REQUEST_DENIED", "UNKNOWN_ERROR"]);

export type HouseViewMarker = "satellite" | "approximate" | "none";

export type HouseViewPrecision = "exact" | "approximate";

export type GoogleOutcome =
  | { action: "image"; marker: "satellite" | null }
  | { action: "none" }
  | { action: "fail" };

/** Trim, lowercase, and collapse whitespace so spacing doesn't split the cache. */
export function normalizeAddress(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").slice(0, MAX_ADDRESS);
}

/** SHA-256 of the cache version plus the normalized address. */
export async function addressKey(normalized: string): Promise<string> {
  const material = `${HOUSE_VIEW_CACHE_VERSION}|${normalized}`;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(material));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function imagePath(hash: string): string {
  return `${hash}.jpg`;
}

export function markerPath(hash: string): string {
  return `${hash}.marker`;
}

export function readMarker(text: string): HouseViewMarker | null {
  const value = text.trim();
  if (value === MARKER_SATELLITE) return "satellite";
  if (value === MARKER_APPROXIMATE) return "approximate";
  if (value === MARKER_NONE) return "none";
  return null;
}

/** Street photos and pinned satellite images are exact. Only the approximate marker is not. */
export function precisionFromMarker(marker: HouseViewMarker | null): HouseViewPrecision {
  return marker === "approximate" ? "approximate" : "exact";
}

export function missAllowed(recentMisses: number): boolean {
  return recentMisses < HOUSE_VIEW_MISS_LIMIT;
}

/** Outdoor panorama nearest an address or `lat,lng`. Pass radiusMeters when the location is the rooftop. */
export function metadataUrl(location: string, key: string, radiusMeters?: number): string {
  const loc = encodeURIComponent(location);
  const radius = radiusMeters == null ? "" : `&radius=${Math.round(radiusMeters)}`;
  return `https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}${radius}&source=outdoor&key=${key}`;
}

/**
 * Remember a miss only when Google answered that there is no picture.
 * Quota, auth, and server errors stay uncached so the next try can succeed.
 */
export function googleOutcome(metadataStatus: string | undefined, imageOk: boolean, imageStatus: number): GoogleOutcome {
  if (imageOk) return { action: "image", marker: metadataStatus === "OK" ? null : "satellite" };
  if (imageStatus >= 400 && imageStatus < 500 && imageStatus !== 429 && !TRANSIENT_METADATA.has(metadataStatus ?? "")) {
    return { action: "none" };
  }
  return { action: "fail" };
}

export type HouseLocationType = "ROOFTOP" | "RANGE_INTERPOLATED" | "PLACE" | "GEOMETRIC_CENTER" | "APPROXIMATE";

export type HousePoint = {
  lat: number;
  lng: number;
  locationType: HouseLocationType;
};

export type OutdoorPano = {
  id: string;
  lat: number;
  lng: number;
};

export type StreetViewMeta = {
  status: string | undefined;
  pano: OutdoorPano | null;
  /** Google answered, and no outdoor panorama is close enough to aim at. */
  noPano: boolean;
};

export type AimedPicture = {
  url: string;
  metadataStatus: string;
  precision: HouseViewPrecision;
};

const PREFERRED_LOCATION_TYPES: readonly HouseLocationType[] = ["ROOFTOP", "RANGE_INTERPOLATED"];
const NO_PANO_STATUS = new Set(["ZERO_RESULTS", "NOT_FOUND"]);

function finiteCoord(value: unknown, limit: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > limit) return null;
  return value;
}

/** Seven decimals is about a centimeter. Trailing zeros are dropped so the URL stays stable. */
export function formatLatLng(lat: number, lng: number): string {
  const trim = (n: number) => {
    const text = n.toFixed(7);
    return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
  };
  return `${trim(lat)},${trim(lng)}`;
}

/** Compass degrees, 0 = north, clockwise. 360 is returned as 0. */
export function compassHeading(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  return ((Math.round(degrees) % 360) + 360) % 360;
}

/** Initial bearing from the panorama camera to the house. */
export function bearingDegrees(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const fromLatRad = (fromLat * Math.PI) / 180;
  const toLatRad = (toLat * Math.PI) / 180;
  const deltaLng = ((toLng - fromLng) * Math.PI) / 180;
  const y = Math.sin(deltaLng) * Math.cos(toLatRad);
  const x = Math.cos(fromLatRad) * Math.sin(toLatRad) - Math.sin(fromLatRad) * Math.cos(toLatRad) * Math.cos(deltaLng);
  return compassHeading((Math.atan2(y, x) * 180) / Math.PI);
}

const EARTH_RADIUS_M = 6_371_000;

/** Great-circle distance. Used to tell a street centerline from a point in front of the houses. */
export function distanceMeters(fromLat: number, fromLng: number, toLat: number, toLng: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const lat1 = toRad(fromLat);
  const lat2 = toRad(toLat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export type GeoBox = {
  northeast: { lat: number; lng: number };
  southwest: { lat: number; lng: number };
};

/** Meters in one degree of latitude. Longitude is shortened by cos(latitude). */
const METERS_PER_DEGREE = 111_320;

/**
 * A geocode box is only a road when its long side is clearly longer than its short side.
 * A square box is a neighborhood or a diagonal street, and the panorama bearing is a better axis.
 */
const ROAD_BOX_RATIO = 1.25;

/**
 * 0 when the box runs north-south, 90 when it runs east-west.
 * Null when the box is missing, tiny, or too square to call a direction.
 * The heading faces north or east, so "right" is a single side.
 */
export function roadHeadingFromBox(box: GeoBox | null, atLat: number): number | null {
  if (!box || !Number.isFinite(atLat)) return null;
  const north = (box.northeast.lat - box.southwest.lat) * METERS_PER_DEGREE;
  const east = (box.northeast.lng - box.southwest.lng) * METERS_PER_DEGREE * Math.cos((atLat * Math.PI) / 180);
  const absNorth = Math.abs(north);
  const absEast = Math.abs(east);
  const long = Math.max(absNorth, absEast);
  const short = Math.min(absNorth, absEast);
  if (long < 1) return null;
  if (short > 0 && long / short < ROAD_BOX_RATIO) return null;
  return absEast > absNorth ? 90 : 0;
}

/**
 * Degrees to add to the road direction so the camera faces the houses.
 * Even numbers, and a missing number, are on the right. Odd numbers are on the left.
 * US cities put even and odd on opposite sides; which side is local, so this is stable rather than universal.
 * A hyphenated range follows the higher number.
 */
export function streetSideDegrees(streetNumber: string | null): number {
  if (!streetNumber) return 90;
  const nums = [...streetNumber.matchAll(/\d+/g)]
    .map((match) => Number(match[0]))
    .filter((n) => Number.isInteger(n));
  if (nums.length === 0) return 90;
  return Math.max(...nums) % 2 === 0 ? 90 : -90;
}

/**
 * Compass heading for an imprecise point.
 * Farther than the centerline, the point is off the road, so the camera looks straight at it.
 * On the centerline, that bearing runs along the street. The long axis of the geocode bounds or viewport
 * (north or east), or that bearing when the box has no axis, is turned toward the houses.
 */
export function approximateHeading(
  panoLat: number,
  panoLng: number,
  pointLat: number,
  pointLng: number,
  frame: { bounds: GeoBox | null; viewport: GeoBox | null },
  streetNumber: string | null,
): number {
  const toward = bearingDegrees(panoLat, panoLng, pointLat, pointLng);
  if (distanceMeters(panoLat, panoLng, pointLat, pointLng) > STREET_CENTERLINE_M) return toward;
  const road = roadHeadingFromBox(frame.bounds, pointLat)
    ?? roadHeadingFromBox(frame.viewport, pointLat)
    ?? toward;
  return compassHeading(road + streetSideDegrees(streetNumber));
}

export function geocodeUrl(address: string, key: string): string {
  return `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${key}`;
}

/**
 * Exact rooftop first, then a range-interpolated point.
 * A partial match is a different building, so it is skipped.
 * A geometric center is not precise enough to aim at one front door. The caller tries Places, then a street photo of the nearest houses.
 */
export function pickHousePoint(payload: unknown): HousePoint | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as { status?: unknown; results?: unknown };
  if (body.status !== "OK" || !Array.isArray(body.results)) return null;
  for (const locationType of PREFERRED_LOCATION_TYPES) {
    for (const raw of body.results) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as {
        partial_match?: unknown;
        geometry?: { location?: { lat?: unknown; lng?: unknown }; location_type?: unknown };
      };
      if (row.partial_match === true) continue;
      if (row.geometry?.location_type !== locationType) continue;
      const lat = finiteCoord(row.geometry.location?.lat, 90);
      const lng = finiteCoord(row.geometry.location?.lng, 180);
      if (lat == null || lng == null) continue;
      return { lat, lng, locationType };
    }
  }
  return null;
}

const MAX_FALLBACK_LINE = 500;

function collapseLog(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * One fallback line. The API key and any URL are removed so the log can be copied.
 * `key` is only used to find and delete itself.
 */
export function houseViewFallback(reason: string, key?: string): string {
  let text = reason;
  const secret = key?.trim() ?? "";
  if (secret) {
    text = text.split(secret).join("[redacted]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) text = text.split(encoded).join("[redacted]");
  }
  text = text.replace(/https?:\/\/\S+/gi, "[url]");
  text = text.replace(/([?&]key=)[^&\s]*/gi, "$1[redacted]");
  const line = `house-view fallback: ${collapseLog(text)}`;
  return line.length <= MAX_FALLBACK_LINE ? line : `${line.slice(0, MAX_FALLBACK_LINE - 3)}...`;
}

function googleField(body: unknown, name: "status" | "error_message"): string {
  if (!body || typeof body !== "object") return "";
  const value = (body as Record<string, unknown>)[name];
  return typeof value === "string" ? value : "";
}

/**
 * Null when Google answered HTTP 2xx with status OK.
 * Otherwise one line with the HTTP status, body.status, and body.error_message.
 */
export function googleStatusFallback(call: string, httpStatus: number, body: unknown, key?: string): string | null {
  const status = collapseLog(googleField(body, "status")) || "missing";
  if (httpStatus >= 200 && httpStatus < 300 && status === "OK") return null;
  const message = googleField(body, "error_message");
  return houseViewFallback(`${call} HTTP ${httpStatus} status=${status} error_message=${message}`, key);
}

function seenLocationType(raw: unknown): string {
  if (!raw || typeof raw !== "object") return "invalid";
  const locationType = (raw as { geometry?: { location_type?: unknown } }).geometry?.location_type;
  if (typeof locationType !== "string") return "missing";
  const trimmed = collapseLog(locationType);
  return trimmed || "missing";
}

/** pickHousePoint found no rooftop or range-interpolated point. */
export function geocodePointFallback(body: unknown, key?: string): string {
  const results = body && typeof body === "object" ? (body as { results?: unknown }).results : undefined;
  const rows = Array.isArray(results) ? results : [];
  const types: string[] = [];
  for (const row of rows) {
    const type = seenLocationType(row);
    if (!types.includes(type)) types.push(type);
  }
  const seen = types.length ? types.join(",") : "none";
  return houseViewFallback(`geocode no precise point results=${rows.length} location_types=${seen}`, key);
}

const ACCEPTED_PLACE_TYPES = new Set(["street_address", "premise", "subpremise"]);
const COARSE_LOCATION_TYPES = ["GEOMETRIC_CENTER", "APPROXIMATE"] as const;
const DEFINITIVE_GEOCODE = new Set(["OK", "ZERO_RESULTS"]);

/** First street-number token. One optional letter, or a hyphenated range. Ordinals such as 4th are not numbers. */
export function streetNumberToken(address: string): string | null {
  const match = address.match(/\b(\d+[a-z]?(?:-\d+[a-z]?)?)\b/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * The formatted address is the same house when its first street-number token equals the input's.
 * A longer number, or a ZIP later in the string, does not count.
 */
export function formattedAddressMatchesStreetNumber(input: string, formatted: string): boolean {
  const wanted = streetNumberToken(input);
  if (!wanted) return false;
  return streetNumberToken(formatted) === wanted;
}

export const PLACES_SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
export const PLACES_FIELD_MASK = "places.location,places.formattedAddress,places.types";
/** The first hit is often the street. A later hit can be the house. */
export const PLACES_MAX_RESULTS = 5;

export type PlacesSearchRequest = {
  url: string;
  headers: {
    "Content-Type": "application/json";
    "X-Goog-Api-Key": string;
    "X-Goog-FieldMask": string;
  };
  body: { textQuery: string; maxResultCount: number };
};

/** Text Search, up to five hits. The key is a header, never part of the URL. */
export function placesSearchRequest(address: string, key: string): PlacesSearchRequest {
  return {
    url: PLACES_SEARCH_URL,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": PLACES_FIELD_MASK,
    },
    body: { textQuery: address, maxResultCount: PLACES_MAX_RESULTS },
  };
}

function placeTypes(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const types = (raw as { types?: unknown }).types;
  if (!Array.isArray(types)) return [];
  const out: string[] = [];
  for (const type of types) {
    if (typeof type !== "string") continue;
    const trimmed = collapseLog(type);
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function acceptedPlaceType(types: string[]): boolean {
  return types.some((type) => ACCEPTED_PLACE_TYPES.has(type.toLowerCase()));
}

function placesLatLng(raw: unknown): { lat: number; lng: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const location = (raw as { location?: unknown }).location;
  if (!location || typeof location !== "object") return null;
  const loc = location as { latitude?: unknown; longitude?: unknown };
  const lat = finiteCoord(loc.latitude, 90);
  const lng = finiteCoord(loc.longitude, 180);
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

export type PlacesDecision = {
  point: HousePoint | null;
  /** Short reason when the result is not a house. Empty when point is set. */
  detail: string;
};

function onePlaceDecision(address: string, place: unknown): PlacesDecision {
  if (!place || typeof place !== "object") return { point: null, detail: "no result" };
  const types = placeTypes(place);
  const typeLabel = types.length ? types.join(",") : "missing";
  if (!acceptedPlaceType(types)) return { point: null, detail: `rejected types=${typeLabel}` };
  const formatted = (place as { formattedAddress?: unknown }).formattedAddress;
  const formattedText = typeof formatted === "string" ? formatted : "";
  if (!formattedAddressMatchesStreetNumber(address, formattedText)) {
    const why = !streetNumberToken(address) || !streetNumberToken(formattedText) ? "missing" : "mismatch";
    return { point: null, detail: `rejected types=${typeLabel} number=${why}` };
  }
  const loc = placesLatLng(place);
  if (!loc) return { point: null, detail: `rejected types=${typeLabel} number=ok location=missing` };
  return { point: { lat: loc.lat, lng: loc.lng, locationType: "PLACE" }, detail: "" };
}

/**
 * The first Text Search hit that is a street address, premise, or subpremise
 * whose formatted address has the same street number as the query.
 * A route or a different number earlier in the list is skipped.
 * When none qualify, detail is the first real rejection, for the fallback log.
 */
export function placesDecision(address: string, payload: unknown): PlacesDecision {
  const places = payload && typeof payload === "object" ? (payload as { places?: unknown }).places : undefined;
  if (!Array.isArray(places) || places.length === 0) return { point: null, detail: "no result" };
  let detail = "";
  for (const place of places) {
    const decision = onePlaceDecision(address, place);
    if (decision.point) return decision;
    if (!detail || detail === "no result") detail = decision.detail;
  }
  return { point: null, detail: detail || "no result" };
}

export function placesPointFallback(address: string, body: unknown, key?: string): string {
  const detail = placesDecision(address, body).detail || "no result";
  return houseViewFallback(`places ${detail}`, key);
}

/** HTTP 2xx with status OK or ZERO_RESULTS. Denied, quota, and transport errors are tried again. */
export function geocodeDefinitive(httpStatus: number, body: unknown): boolean {
  if (httpStatus < 200 || httpStatus >= 300) return false;
  return DEFINITIVE_GEOCODE.has(googleField(body, "status"));
}

/** HTTP 2xx and no Places error object. An empty places list is a real answer. */
export function placesDefinitive(httpStatus: number, body: unknown): boolean {
  if (httpStatus < 200 || httpStatus >= 300) return false;
  if (!body || typeof body !== "object") return false;
  return (body as { error?: unknown }).error == null;
}

/** Null when Places answered HTTP 2xx without an error object. */
export function placesStatusFallback(httpStatus: number, body: unknown, key?: string): string | null {
  if (placesDefinitive(httpStatus, body)) return null;
  const error = body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
  const record = error && typeof error === "object" ? error as { status?: unknown; message?: unknown } : null;
  const status = typeof record?.status === "string" && collapseLog(record.status) ? collapseLog(record.status) : "missing";
  const message = typeof record?.message === "string" ? record.message : "";
  return houseViewFallback(`places HTTP ${httpStatus} status=${status} error_message=${message}`, key);
}

function parseGeoBox(raw: unknown): GeoBox | null {
  if (!raw || typeof raw !== "object") return null;
  const box = raw as {
    northeast?: { lat?: unknown; lng?: unknown };
    southwest?: { lat?: unknown; lng?: unknown };
  };
  const neLat = finiteCoord(box.northeast?.lat, 90);
  const neLng = finiteCoord(box.northeast?.lng, 180);
  const swLat = finiteCoord(box.southwest?.lat, 90);
  const swLng = finiteCoord(box.southwest?.lng, 180);
  if (neLat == null || neLng == null || swLat == null || swLng == null) return null;
  if (neLat < swLat) return null;
  return { northeast: { lat: neLat, lng: neLng }, southwest: { lat: swLat, lng: swLng } };
}

type CoarseFrame = { point: HousePoint; bounds: GeoBox | null; viewport: GeoBox | null };

function coarseFromResults(results: unknown[], locationType: HouseLocationType, partial: boolean): CoarseFrame | null {
  for (const raw of results) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as {
      partial_match?: unknown;
      geometry?: {
        location?: { lat?: unknown; lng?: unknown };
        location_type?: unknown;
        bounds?: unknown;
        viewport?: unknown;
      };
    };
    if ((row.partial_match === true) !== partial) continue;
    if (row.geometry?.location_type !== locationType) continue;
    const lat = finiteCoord(row.geometry.location?.lat, 90);
    const lng = finiteCoord(row.geometry.location?.lng, 180);
    if (lat == null || lng == null) continue;
    return {
      point: { lat, lng, locationType },
      bounds: parseGeoBox(row.geometry.bounds),
      viewport: parseGeoBox(row.geometry.viewport),
    };
  }
  return null;
}

/**
 * Best point that is not precise enough to aim at one front door, plus the box that orients the street.
 * Geometric center first, then approximate. A non-partial result wins over a partial one of the same type.
 */
function coarseGeometry(payload: unknown): CoarseFrame | null {
  if (!payload || typeof payload !== "object") return null;
  const body = payload as { status?: unknown; results?: unknown };
  if (body.status !== "OK" || !Array.isArray(body.results)) return null;
  for (const locationType of COARSE_LOCATION_TYPES) {
    for (const partial of [false, true]) {
      const frame = coarseFromResults(body.results, locationType, partial);
      if (frame) return frame;
    }
  }
  return null;
}

/** Best point that is not precise enough to aim at one front door. */
export function pickCoarsePoint(payload: unknown): HousePoint | null {
  return coarseGeometry(payload)?.point ?? null;
}

export function coarseSatelliteFallback(locationType: HouseLocationType, key?: string): string {
  return houseViewFallback(`satellite location_type=${locationType}`, key);
}

/** An imprecise point had an outdoor panorama, so the photo is street-level instead of satellite. */
export function streetApproxFallback(locationType: HouseLocationType, radiusMeters: number, key?: string): string {
  return houseViewFallback(`street-approx location_type=${locationType} radius=${Math.round(radiusMeters)}`, key);
}

/**
 * 100m after a definitive miss at a shorter radius. A panorama or an error stops the search.
 * Precise addresses do not call this.
 */
export function nextOutdoorRadius(meta: StreetViewMeta, radiusMeters: number): number | null {
  if (meta.pano || !meta.noPano) return null;
  if (radiusMeters >= APPROX_STREET_RADIUS_M) return null;
  return APPROX_STREET_RADIUS_M;
}

export type HouseChoice =
  | { source: "geocode" | "places"; point: HousePoint; aim: true }
  | { source: "coarse"; point: HousePoint; aim: false; bounds: GeoBox | null; viewport: GeoBox | null }
  | { source: "none"; point: null; aim: false };

/**
 * Rooftop or range-interpolated geocode, then an accepted Places hit, then the best coarse geocode point.
 * `places` null means Text Search was not called.
 * A coarse point keeps the bounds and viewport so the camera can turn toward the houses.
 */
export function chooseHousePoint(address: string, geocode: unknown, places: unknown | null): HouseChoice {
  const precise = pickHousePoint(geocode);
  if (precise) return { source: "geocode", point: precise, aim: true };
  if (places != null) {
    const placed = placesDecision(address, places).point;
    if (placed) return { source: "places", point: placed, aim: true };
  }
  const coarse = coarseGeometry(geocode);
  if (coarse) {
    return {
      source: "coarse",
      aim: false,
      point: coarse.point,
      bounds: coarse.bounds,
      viewport: coarse.viewport,
    };
  }
  return { source: "none", point: null, aim: false };
}

export function parseStreetViewMetadata(payload: unknown): StreetViewMeta {
  if (!payload || typeof payload !== "object") return { status: undefined, pano: null, noPano: false };
  const body = payload as {
    status?: unknown;
    pano_id?: unknown;
    location?: { lat?: unknown; lng?: unknown };
  };
  const status = typeof body.status === "string" ? body.status : undefined;
  const lat = finiteCoord(body.location?.lat, 90);
  const lng = finiteCoord(body.location?.lng, 180);
  const id = typeof body.pano_id === "string" ? body.pano_id.trim() : "";
  if (status === "OK" && id && lat != null && lng != null) {
    return { status, pano: { id, lat, lng }, noPano: false };
  }
  return { status, pano: null, noPano: status === "OK" || NO_PANO_STATUS.has(status ?? "") };
}

/** Street photo by panorama id. Heading is degrees clockwise from north. Exact photos use the default field of view. */
export function aimedStreetViewUrl(panoId: string, heading: number, key: string, fov = STREET_VIEW_FOV): string {
  const pano = encodeURIComponent(panoId);
  const aim = compassHeading(heading);
  const frame = Math.round(fov);
  return `https://maps.googleapis.com/maps/api/streetview?size=${HOUSE_VIEW_IMAGE_SIZE}&pano=${pano}&heading=${aim}&fov=${frame}&pitch=${STREET_VIEW_PITCH}&key=${key}`;
}

export function satelliteZoom(locationType: HouseLocationType): number {
  if (locationType === "ROOFTOP" || locationType === "PLACE") return ROOFTOP_SATELLITE_ZOOM;
  return INTERPOLATED_SATELLITE_ZOOM;
}

/** A rooftop, an interpolated point, or an accepted Places hit. A center or an approximation is not. */
export function satelliteMarksPoint(locationType: HouseLocationType): boolean {
  return locationType === "ROOFTOP" || locationType === "RANGE_INTERPOLATED" || locationType === "PLACE";
}

/** Satellite centered on the house. The pin is omitted when the point is only a center or an approximation. */
export function rooftopSatelliteUrl(lat: number, lng: number, zoom: number, key: string, mark = true): string {
  const loc = formatLatLng(lat, lng);
  const marker = mark ? `&markers=${encodeURIComponent(`color:red|${loc}`)}` : "";
  return `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(loc)}&zoom=${zoom}&size=${HOUSE_VIEW_IMAGE_SIZE}&scale=2&maptype=satellite${marker}&key=${key}`;
}

function satelliteImage(point: HousePoint, metadataStatus: string, key: string): AimedPicture {
  const mark = satelliteMarksPoint(point.locationType);
  return {
    url: rooftopSatelliteUrl(point.lat, point.lng, satelliteZoom(point.locationType), key, mark),
    metadataStatus,
    precision: mark ? "exact" : "approximate",
  };
}

/**
 * Aimed street photo when an outdoor panorama is close enough.
 * Satellite with a pin when this precise point has no panorama.
 * Null when the metadata call failed and should be retried rather than cached.
 */
export function aimedView(point: HousePoint, meta: StreetViewMeta, key: string): AimedPicture | null {
  if (meta.pano) {
    const heading = bearingDegrees(meta.pano.lat, meta.pano.lng, point.lat, point.lng);
    return { url: aimedStreetViewUrl(meta.pano.id, heading, key), metadataStatus: "OK", precision: "exact" };
  }
  if (!meta.noPano) return null;
  const metadataStatus = meta.status && meta.status !== "OK" ? meta.status : "ZERO_RESULTS";
  return satelliteImage(point, metadataStatus, key);
}

/**
 * Aimed street photo for a precise point.
 * An imprecise point is a wider street photo of the nearest houses when an outdoor panorama exists.
 * Satellite with no pin is only the fallback when that search finds no panorama.
 * Null when metadata failed and should be retried rather than cached.
 * `address` supplies the street number used to pick which side of the road to face.
 */
export function housePicture(choice: HouseChoice, meta: StreetViewMeta | null, key: string, address = ""): AimedPicture | null {
  if (choice.source === "none") return null;
  if (choice.source === "coarse") {
    if (!meta) return null;
    if (meta.pano) {
      const heading = approximateHeading(
        meta.pano.lat,
        meta.pano.lng,
        choice.point.lat,
        choice.point.lng,
        { bounds: choice.bounds, viewport: choice.viewport },
        streetNumberToken(address),
      );
      return {
        url: aimedStreetViewUrl(meta.pano.id, heading, key, APPROX_STREET_FOV),
        metadataStatus: "OK",
        precision: "approximate",
      };
    }
    if (!meta.noPano) return null;
    const metadataStatus = meta.status && meta.status !== "OK" ? meta.status : "ZERO_RESULTS";
    return satelliteImage(choice.point, metadataStatus, key);
  }
  if (!meta) return null;
  return aimedView(choice.point, meta, key);
}

const MISSING_OBJECT_TEXT = /nosuchkey|not_found|object not found/i;
const MAX_STORAGE_ERROR_BYTES = 4096;

function missingStatus(value: unknown): boolean {
  if (typeof value === "number") return value === 400 || value === 404;
  if (typeof value === "string" && value.trim() !== "") {
    const status = Number(value);
    return status === 400 || status === 404;
  }
  return false;
}

function missingText(value: unknown): boolean {
  return typeof value === "string" && MISSING_OBJECT_TEXT.test(value);
}

function storageRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function recordIsMissing(record: Record<string, unknown>): boolean {
  return missingStatus(record.status)
    || missingStatus(record.statusCode)
    || missingText(record.name)
    || missingText(record.code)
    || missingText(record.error)
    || missingText(record.message);
}

function headerValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== "object") return null;
  const readable = headers as { get?: (header: string) => string | null };
  if (typeof readable.get === "function") return readable.get(name);
  const raw = (headers as Record<string, unknown>)[name] ?? (headers as Record<string, unknown>)[name.toLowerCase()];
  return typeof raw === "string" ? raw : null;
}

/** Storage error bodies are a few dozen bytes. Skip anything larger than this. */
function declaredLength(headers: unknown): number | null {
  const raw = headerValue(headers, "content-length");
  if (raw == null || raw.trim() === "") return null;
  const length = Number(raw);
  return Number.isFinite(length) && length >= 0 ? length : null;
}

function errorBodyType(headers: unknown): boolean {
  const type = (headerValue(headers, "content-type") ?? "").toLowerCase();
  if (!type) return true;
  return type.includes("json") || type.includes("xml") || type.includes("text/plain");
}

async function cappedText(response: Record<string, unknown>): Promise<string | null> {
  const body = response.body as { getReader?: () => ReadableStreamDefaultReader<Uint8Array> } | null | undefined;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > MAX_STORAGE_ERROR_BYTES) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    } catch {
      try { await reader.cancel(); } catch { /* the copy is unusable */ }
      return null;
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof response.text !== "function") return null;
  const text = await (response.text as () => Promise<string>)();
  return text.length <= MAX_STORAGE_ERROR_BYTES ? text : null;
}

/** Read a small JSON or XML error body. A locked or oversized body is left alone. */
async function bodyIsMissing(record: Record<string, unknown>): Promise<boolean> {
  if (record.bodyUsed === true || typeof record.clone !== "function") return false;
  if (!errorBodyType(record.headers)) return false;
  const length = declaredLength(record.headers);
  if (length != null && length > MAX_STORAGE_ERROR_BYTES) return false;
  try {
    const copy = storageRecord(record.clone.call(record));
    if (!copy) return false;
    const text = await cappedText(copy);
    return text != null && missingText(text);
  } catch {
    return false;
  }
}

async function valueIsMissing(value: unknown): Promise<boolean> {
  const record = storageRecord(value);
  if (!record) return false;
  if (recordIsMissing(record)) return true;
  return bodyIsMissing(record);
}

/**
 * True when the bucket has no object at this path.
 * storage-js 2.7.0 turns that download into StorageUnknownError. The message is empty
 * ("{}"), and the HTTP 400 plus NoSuchKey text stay on the underlying response.
 */
export async function missingObject(error: unknown): Promise<boolean> {
  if (await valueIsMissing(error)) return true;
  const original = storageRecord(error)?.originalError;
  if (original == null || original === error) return false;
  return valueIsMissing(original);
}
