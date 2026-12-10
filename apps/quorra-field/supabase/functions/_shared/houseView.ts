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
 * v6 aimed a coarse point at the nearest houses, or stored a satellite image.
 * v7 accepted only a rooftop or a Places hit within 30m, and stored no map.
 * v8 keys are `v8|` plus the address sent to Google, so those photos are left unused.
 */
export const HOUSE_VIEW_CACHE_VERSION = "v8";

/** 16:9, same frame the app shows. Street View Static API caps the width at 640 and has no scale parameter. */
export const HOUSE_VIEW_IMAGE_SIZE = "640x360";

/** Older outdoor search. A photo is no longer accepted at this distance. */
export const STREET_VIEW_RADIUS_M = 50;

/**
 * The outdoor panorama has to be this close to a rooftop or a Places premise / street address.
 * Farther than this, the camera is on a road, a wall, or the next lot.
 */
export const GOOD_STREET_RADIUS_M = 30;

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
/** Written beside the jpeg when the picture is a hybrid map, not a street photo. */
export const MARKER_MAP = "map";

/** Sent on the image response so the app can caption an imprecise photo. `none` means no photo was returned. */
export const HOUSE_VIEW_PRECISION_HEADER = "X-House-View-Precision";

/** `lat,lng` of a precise house point, when Google placed one. The app opens interactive Street View there. */
export const HOUSE_VIEW_VIEWPOINT_HEADER = "X-House-View-Viewpoint";

const MAX_ADDRESS = 200;
const TRANSIENT_METADATA = new Set(["OVER_QUERY_LIMIT", "REQUEST_DENIED", "UNKNOWN_ERROR"]);

export type HouseViewMarker = "satellite" | "approximate" | "none" | "map";

export type HouseViewPrecision = "exact" | "approximate" | "none" | "map";

export type GoogleOutcome =
  | { action: "image"; marker: "satellite" | null }
  | { action: "none" }
  | { action: "fail" };

/** Trim, lowercase, and collapse whitespace so spacing doesn't split the cache. */
export function normalizeAddress(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").slice(0, MAX_ADDRESS);
}

const US_STATE_CODES = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "),
);

export function isUsState(value: string | null | undefined): boolean {
  const code = (value ?? "").trim().toUpperCase();
  return US_STATE_CODES.has(code);
}

/**
 * True when the line already has a city, a state, or a ZIP.
 * "3136 declaration ave" does not. "3136 declaration ave, lincoln" does.
 */
export function addressHasLocality(address: string): boolean {
  const text = address.replace(/\s+/g, " ").trim();
  if (/\b\d{5}(?:-\d{4})?\s*$/.test(text)) return true;
  if (/,\s*\d{5}(?:-\d{4})?\b/.test(text)) return true;
  const stateZip = text.match(/\b([a-z]{2})\s+\d{5}(?:-\d{4})?\s*$/i);
  if (stateZip && isUsState(stateZip[1])) return true;
  const endState = text.match(/,\s*([a-z]{2})\s*$/i);
  if (endState && isUsState(endState[1])) return true;
  const parts = text.split(",").map((part) => part.trim()).filter(Boolean);
  const tail = parts[parts.length - 1] ?? "";
  return parts.length >= 2 && /[a-z]/i.test(tail) && !/\d/.test(tail);
}

/**
 * City and state from the business profile.
 * A full "street, city, ST ZIP" works, and so does "City, ST" such as "Rocklin, CA".
 * The state column wins when it is a US code. The parsed state is used when the column is blank.
 */
export function businessLocality(address: string | null | undefined, state: string | null | undefined): { city: string | null; state: string | null } {
  const text = (address ?? "").replace(/\s+/g, " ").trim();
  const match = text.match(/^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/);
  let parsedCity = match?.[2]?.trim() ?? "";
  let parsedState = match?.[3]?.toUpperCase() ?? "";
  if (!parsedCity) {
    const cityState = text.match(/^([^,\d]+?),\s*([A-Za-z]{2})(?:\s+\d{5}(?:-\d{4})?)?$/);
    if (cityState && isUsState(cityState[2])) {
      parsedCity = cityState[1].trim();
      parsedState = cityState[2].toUpperCase();
    }
  }
  const column = (state ?? "").trim().toUpperCase();
  const resolvedState = isUsState(column) ? column : (isUsState(parsedState) ? parsedState : null);
  const city = parsedCity && !/\d/.test(parsedCity) ? parsedCity : null;
  return { city, state: resolvedState };
}

/** Append the business city and state when the job address has neither, plus no ZIP. */
export function qualifyAddress(address: string, city: string | null, state: string | null): string {
  const trimmed = address.replace(/\s+/g, " ").trim();
  if (!trimmed || addressHasLocality(trimmed)) return trimmed;
  const suffix = [city?.replace(/\s+/g, " ").trim() ?? "", state?.replace(/\s+/g, " ").trim() ?? ""].filter(Boolean).join(", ");
  return suffix ? `${trimmed}, ${suffix}` : trimmed;
}

export function parseViewpoint(value: string | null | undefined): { lat: number; lng: number } | null {
  if (!value) return null;
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/** Interactive Street View at a precise point, or a Maps search when Google did not place the house. */
export function streetViewUrl(address: string, viewpoint: string | { lat: number; lng: number } | null): string {
  const point = typeof viewpoint === "string" || viewpoint == null ? parseViewpoint(viewpoint) : viewpoint;
  if (point) return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${point.lat},${point.lng}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address.trim())}`;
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

/** `lat,lng` for the Street View button. Absent when Google never placed the house. */
export function pointPath(hash: string): string {
  return `${hash}.point`;
}

export function readMarker(text: string): HouseViewMarker | null {
  const value = text.trim();
  if (value === MARKER_SATELLITE) return "satellite";
  if (value === MARKER_APPROXIMATE) return "approximate";
  if (value === MARKER_NONE) return "none";
  if (value === MARKER_MAP) return "map";
  return null;
}

/** A street photo is exact. A hybrid map is map. An approximate marker is the old imprecise caption. */
export function precisionFromMarker(marker: HouseViewMarker | null): HouseViewPrecision {
  if (marker === "map") return "map";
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
  copyright: string;
  /** YYYY-MM from Street View metadata, when Google sent one. */
  date: string | null;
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

/** `components` keeps the hit in the US. `region` prefers US when the address is only a street. */
export function geocodeUrl(address: string, key: string): string {
  return `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&components=country:US&region=us&key=${key}`;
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

const ACCEPTED_PLACE_TYPES = new Set(["street_address", "premise"]);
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
  body: { textQuery: string; maxResultCount: number; regionCode: "US" };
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
    body: { textQuery: address, maxResultCount: PLACES_MAX_RESULTS, regionCode: "US" },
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
 * The first Text Search hit that is a street address or premise
 * whose formatted address has the same street number as the query.
 * A subpremise is a unit, not the front of the building, so it is skipped.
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
 * A rooftop geocode, then an accepted Places hit (street address or premise).
 * A range-interpolated point, a geometric center, and an approximate point are not a front door.
 * `places` null means Text Search was not called.
 */
export function chooseHousePoint(address: string, geocode: unknown, places: unknown | null): HouseChoice {
  const precise = pickHousePoint(geocode);
  if (precise?.locationType === "ROOFTOP") return { source: "geocode", point: precise, aim: true };
  if (places != null) {
    const placed = placesDecision(address, places).point;
    if (placed) return { source: "places", point: placed, aim: true };
  }
  return { source: "none", point: null, aim: false };
}

export function parseStreetViewMetadata(payload: unknown): StreetViewMeta {
  if (!payload || typeof payload !== "object") return { status: undefined, pano: null, noPano: false };
  const body = payload as {
    status?: unknown;
    pano_id?: unknown;
    location?: { lat?: unknown; lng?: unknown };
    copyright?: unknown;
    date?: unknown;
  };
  const status = typeof body.status === "string" ? body.status : undefined;
  const lat = finiteCoord(body.location?.lat, 90);
  const lng = finiteCoord(body.location?.lng, 180);
  const id = typeof body.pano_id === "string" ? body.pano_id.trim() : "";
  if (status === "OK" && id && lat != null && lng != null) {
    const copyright = typeof body.copyright === "string" ? body.copyright.trim() : "";
    const date = typeof body.date === "string" && /^\d{4}-\d{2}$/.test(body.date.trim()) ? body.date.trim() : null;
    return { status, pano: { id, lat, lng, copyright, date }, noPano: false };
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

/**
 * Geocoding API v4 SearchDestinations. Replaces the experimental v3 BUILDING_AND_ENTRANCES lookup.
 * Billed on the Geocoding SKU (Essentials). The key is a header, never part of the URL.
 */
export const DESTINATIONS_URL = "https://geocode.googleapis.com/v4/geocode/destinations";
export const DESTINATIONS_FIELD_MASK = [
  "destinations.primary.formattedAddress",
  "destinations.primary.postalAddress",
  "destinations.primary.structureType",
  "destinations.primary.location",
  "destinations.primary.displayPolygon",
  "destinations.containingPlaces.formattedAddress",
  "destinations.containingPlaces.postalAddress",
  "destinations.containingPlaces.structureType",
  "destinations.containingPlaces.location",
  "destinations.containingPlaces.displayPolygon",
  "destinations.subDestinations.formattedAddress",
  "destinations.subDestinations.postalAddress",
  "destinations.subDestinations.structureType",
  "destinations.subDestinations.location",
  "destinations.subDestinations.displayPolygon",
  "destinations.entrances.location",
  "destinations.entrances.tags",
  "destinations.navigationPoints.location",
].join(",");

export type DestinationsRequest = {
  url: string;
  headers: {
    "Content-Type": "application/json";
    "X-Goog-Api-Key": string;
    "X-Goog-FieldMask": string;
  };
  body: {
    addressQuery: { addressQuery: string };
    regionCode: "US";
  };
};

export function destinationsSearchRequest(address: string, key: string): DestinationsRequest {
  return {
    url: DESTINATIONS_URL,
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": DESTINATIONS_FIELD_MASK,
    },
    body: { addressQuery: { addressQuery: address }, regionCode: "US" },
  };
}

/** HTTP 2xx and no error object. An empty destinations list is a real answer. */
export function destinationsOk(httpStatus: number, body: unknown): boolean {
  if (httpStatus < 200 || httpStatus >= 300) return false;
  if (!body || typeof body !== "object") return false;
  return (body as { error?: unknown }).error == null;
}

export type HouseTargetKind = "entrance" | "building" | "rooftop";

export type HouseTarget = {
  lat: number;
  lng: number;
  kind: HouseTargetKind;
  /** A red pin is drawn only for an address-matched building or entrance, or a rooftop. */
  pin: boolean;
  navigation: { lat: number; lng: number }[];
};

const ROOFTOP_STRUCTURES = new Set(["POINT", "BUILDING", "SECTION"]);

type PlaceViewRaw = {
  formattedAddress?: unknown;
  postalAddress?: { addressLines?: unknown };
  structureType?: unknown;
  location?: { latitude?: unknown; longitude?: unknown };
  displayPolygon?: unknown;
};

function asPlace(raw: unknown): PlaceViewRaw | null {
  if (!raw || typeof raw !== "object") return null;
  return raw as PlaceViewRaw;
}

function placeLines(place: PlaceViewRaw): string {
  const lines = place.postalAddress?.addressLines;
  if (!Array.isArray(lines)) return "";
  return lines.filter((line): line is string => typeof line === "string").join(" ");
}

/** The place is this house when its street number matches the request. */
function placeMatchesAddress(requested: string, place: PlaceViewRaw): boolean {
  if (!streetNumberToken(requested)) return false;
  const formatted = typeof place.formattedAddress === "string" ? place.formattedAddress : "";
  if (formatted && formattedAddressMatchesStreetNumber(requested, formatted)) return true;
  const lines = placeLines(place);
  return Boolean(lines) && formattedAddressMatchesStreetNumber(requested, lines);
}

function placeLocation(place: PlaceViewRaw): { lat: number; lng: number } | null {
  const lat = finiteCoord(place.location?.latitude, 90);
  const lng = finiteCoord(place.location?.longitude, 180);
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

function ringCentroid(ring: unknown): { lat: number; lng: number; area: number } | null {
  if (!Array.isArray(ring)) return null;
  const pts = ring.filter((point): point is number[] => (
    Array.isArray(point) && point.length >= 2 && Number.isFinite(point[0]) && Number.isFinite(point[1])
  ));
  if (pts.length >= 2) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) pts.pop();
  }
  if (pts.length < 3) return null;
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    const cross = x1 * y2 - x2 * y1;
    area2 += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(area2) < 1e-14) {
    const lng = pts.reduce((sum, point) => sum + point[0], 0) / pts.length;
    const lat = pts.reduce((sum, point) => sum + point[1], 0) / pts.length;
    return { lat, lng, area: 0 };
  }
  return { lng: cx / (3 * area2), lat: cy / (3 * area2), area: Math.abs(area2 / 2) };
}

/** Centroid of a GeoJSON Polygon or MultiPolygon. Coordinates are [lng, lat]. */
export function outlineCentroid(polygon: unknown): { lat: number; lng: number } | null {
  if (!polygon || typeof polygon !== "object") return null;
  const shape = polygon as { type?: unknown; coordinates?: unknown };
  const rings: unknown[] = [];
  if (shape.type === "Polygon" && Array.isArray(shape.coordinates)) rings.push(shape.coordinates[0]);
  if (shape.type === "MultiPolygon" && Array.isArray(shape.coordinates)) {
    for (const poly of shape.coordinates) {
      if (Array.isArray(poly)) rings.push(poly[0]);
    }
  }
  let best: { lat: number; lng: number; area: number } | null = null;
  for (const ring of rings) {
    const centroid = ringCentroid(ring);
    if (!centroid) continue;
    if (!best || centroid.area > best.area) best = centroid;
  }
  if (!best || Math.abs(best.lat) > 90 || Math.abs(best.lng) > 180) return null;
  return { lat: best.lat, lng: best.lng };
}

function buildingPlaces(dest: { primary?: unknown; containingPlaces?: unknown; subDestinations?: unknown }): PlaceViewRaw[] {
  const out: PlaceViewRaw[] = [];
  for (const raw of [dest.primary, ...(Array.isArray(dest.containingPlaces) ? dest.containingPlaces : []), ...(Array.isArray(dest.subDestinations) ? dest.subDestinations : [])]) {
    const place = asPlace(raw);
    if (place && place.structureType === "BUILDING") out.push(place);
  }
  return out;
}

function navigationPoints(dest: { navigationPoints?: unknown }): { lat: number; lng: number }[] {
  if (!Array.isArray(dest.navigationPoints)) return [];
  const out: { lat: number; lng: number }[] = [];
  for (const raw of dest.navigationPoints) {
    if (!raw || typeof raw !== "object") continue;
    const point = placeLocation({ location: (raw as { location?: { latitude?: unknown; longitude?: unknown } }).location });
    if (point) out.push(point);
  }
  return out;
}

function entrancePoint(dest: { entrances?: unknown }): { lat: number; lng: number } | null {
  if (!Array.isArray(dest.entrances)) return null;
  const points: { lat: number; lng: number; preferred: boolean }[] = [];
  for (const raw of dest.entrances) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as { location?: { latitude?: unknown; longitude?: unknown }; tags?: unknown };
    const point = placeLocation({ location: row.location });
    if (!point) continue;
    const tags = Array.isArray(row.tags) ? row.tags : [];
    points.push({ ...point, preferred: tags.some((tag) => typeof tag === "string" && tag.toUpperCase() === "PREFERRED") });
  }
  return (points.find((point) => point.preferred) ?? points[0]) ?? null;
}

function destinationUsable(address: string, dest: { primary?: unknown; containingPlaces?: unknown; subDestinations?: unknown }): boolean {
  const primary = asPlace(dest.primary);
  if (streetNumberToken(address)) {
    if (primary && placeMatchesAddress(address, primary)) return true;
    return buildingPlaces(dest).some((place) => placeMatchesAddress(address, place));
  }
  const type = typeof primary?.structureType === "string" ? primary.structureType : "";
  return ROOFTOP_STRUCTURES.has(type);
}

/**
 * Entrance, then an address-matched building outline, then a rooftop-like point.
 * A grounds-only result, or a building whose street number is a neighbor, is no target.
 */
export function chooseDestinationTarget(address: string, payload: unknown): HouseTarget | null {
  const destinations = payload && typeof payload === "object" ? (payload as { destinations?: unknown }).destinations : undefined;
  if (!Array.isArray(destinations)) return null;
  for (const raw of destinations) {
    if (!raw || typeof raw !== "object") continue;
    const dest = raw as { primary?: unknown; containingPlaces?: unknown; subDestinations?: unknown; entrances?: unknown; navigationPoints?: unknown };
    if (!destinationUsable(address, dest)) continue;
    const navigation = navigationPoints(dest);
    const entrance = entrancePoint(dest);
    if (entrance) return { ...entrance, kind: "entrance", pin: true, navigation };
    for (const place of buildingPlaces(dest)) {
      if (!placeMatchesAddress(address, place)) continue;
      const centroid = outlineCentroid(place.displayPolygon);
      if (centroid) return { ...centroid, kind: "building", pin: true, navigation };
    }
    const primary = asPlace(dest.primary);
    const type = typeof primary?.structureType === "string" ? primary.structureType : "";
    if (primary && ROOFTOP_STRUCTURES.has(type) && (!streetNumberToken(address) || placeMatchesAddress(address, primary))) {
      const roof = placeLocation(primary);
      if (roof) return { ...roof, kind: "rooftop", pin: true, navigation };
    }
  }
  return null;
}

/** v3 geocode fallback. Only a ROOFTOP point is a house. A range or a center is not. */
export function chooseGeocodeTarget(payload: unknown): HouseTarget | null {
  const point = pickHousePoint(payload);
  if (!point || point.locationType !== "ROOFTOP") return null;
  return { lat: point.lat, lng: point.lng, kind: "rooftop", pin: true, navigation: [] };
}

/** Move `meters` from a point. Bearing 0 is north. */
export function offsetByMeters(lat: number, lng: number, meters: number, bearingDeg: number): { lat: number; lng: number } {
  const rad = (compassHeading(bearingDeg) * Math.PI) / 180;
  const north = meters * Math.cos(rad);
  const east = meters * Math.sin(rad);
  const dLat = north / METERS_PER_DEGREE;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const dLng = Math.abs(cosLat) < 1e-6 ? 0 : east / (METERS_PER_DEGREE * cosLat);
  return { lat: lat + dLat, lng: lng + dLng };
}

/** How many Street View metadata calls one address may make. */
export const PANO_SAMPLE_LIMIT = 15;
export const PANO_RING_METERS = [15, 25, 40] as const;
const PANO_RING_BEARINGS = [0, 45, 90, 135, 180, 225, 270, 315];

/** Target, then navigation points, then rings at 15m, 25m, and 40m. Never more than 15. */
export function metadataSamplePoints(
  target: { lat: number; lng: number },
  navigation: { lat: number; lng: number }[],
  limit = PANO_SAMPLE_LIMIT,
): { lat: number; lng: number }[] {
  const points: { lat: number; lng: number }[] = [];
  const seen = new Set<string>();
  const push = (point: { lat: number; lng: number }) => {
    if (points.length >= limit) return;
    const key = `${point.lat.toFixed(5)},${point.lng.toFixed(5)}`;
    if (seen.has(key)) return;
    seen.add(key);
    points.push(point);
  };
  push(target);
  for (const point of navigation) push(point);
  for (const meters of PANO_RING_METERS) {
    for (const bearing of PANO_RING_BEARINGS) push(offsetByMeters(target.lat, target.lng, meters, bearing));
  }
  return points;
}

/** User and realtor panoramas are not a photo of the house. */
export function isGoogleCopyright(copyright: string | null | undefined): boolean {
  return /google/i.test(copyright ?? "");
}

/** Months since 2000-01. Missing or unreadable dates score as oldest. */
export function panoDateValue(date: string | null | undefined): number {
  const match = date?.match(/^(\d{4})-(\d{2})$/);
  if (!match) return 0;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return 0;
  return (Number(match[1]) - 2000) * 12 + month;
}

/**
 * Higher is better. Distance peaks at 16m and falls off hard past 40m.
 * A panorama on the navigation-point side of the house beats one in the backyard.
 * A newer Google date wins when distance and side are the same.
 */
export function panoScore(
  pano: { lat: number; lng: number; date?: string | null },
  target: { lat: number; lng: number },
  navigation: { lat: number; lng: number }[],
): number {
  const meters = distanceMeters(pano.lat, pano.lng, target.lat, target.lng);
  let score = 80 - Math.abs(meters - 16) * 2;
  if (meters > 40) score -= 40;
  const nav = navigation[0];
  if (nav) {
    const toRoadLat = nav.lat - target.lat;
    const toRoadLng = nav.lng - target.lng;
    const toPanoLat = pano.lat - target.lat;
    const toPanoLng = pano.lng - target.lng;
    if (toRoadLat * toPanoLat + toRoadLng * toPanoLng > 0) score += 25;
  }
  score += panoDateValue(pano.date) * 0.15;
  return score;
}

/** The best Google-copyright panorama. The same pano id is kept once. */
export function chooseBestPano(
  panos: OutdoorPano[],
  target: { lat: number; lng: number },
  navigation: { lat: number; lng: number }[],
): OutdoorPano | null {
  const byId = new Map<string, OutdoorPano>();
  for (const pano of panos) {
    if (!isGoogleCopyright(pano.copyright) || byId.has(pano.id)) continue;
    byId.set(pano.id, pano);
  }
  let best: OutdoorPano | null = null;
  let bestScore = -Infinity;
  for (const pano of byId.values()) {
    const score = panoScore(pano, target, navigation);
    if (score > bestScore) {
      best = pano;
      bestScore = score;
    }
  }
  return best;
}

/** Field of view that frames about 15m of facade, clamped to 35–80°. */
export const STREET_FOV_MIN = 35;
export const STREET_FOV_MAX = 80;
export function streetViewFov(distanceM: number): number {
  const dist = Math.max(distanceM, 1);
  const degrees = (2 * Math.atan(15 / dist) * 180) / Math.PI;
  return Math.round(Math.min(STREET_FOV_MAX, Math.max(STREET_FOV_MIN, degrees)));
}

/** Hybrid map at the lot. The pin is omitted only when the caller has no precise target. */
export function hybridMapUrl(lat: number, lng: number, key: string, pin = true): string {
  const loc = formatLatLng(lat, lng);
  const marker = pin ? `&markers=${encodeURIComponent(`color:red|${loc}`)}` : "";
  return `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(loc)}&zoom=19&size=${HOUSE_VIEW_IMAGE_SIZE}&scale=2&maptype=hybrid${marker}&key=${key}`;
}

export function satelliteZoom(locationType: HouseLocationType): number {
  if (locationType === "ROOFTOP" || locationType === "PLACE") return ROOFTOP_SATELLITE_ZOOM;
  return INTERPOLATED_SATELLITE_ZOOM;
}

/** A rooftop, an interpolated point, or an accepted Places hit. A center or an approximation is not. */
export function satelliteMarksPoint(locationType: HouseLocationType): boolean {
  return locationType === "ROOFTOP" || locationType === "RANGE_INTERPOLATED" || locationType === "PLACE";
}

/**
 * Satellite URL builder kept for tests. The house-view function does not request it.
 * A pin is omitted when the point is only a center or an approximation.
 */
export function rooftopSatelliteUrl(lat: number, lng: number, zoom: number, key: string, mark = true): string {
  const loc = formatLatLng(lat, lng);
  const marker = mark ? `&markers=${encodeURIComponent(`color:red|${loc}`)}` : "";
  return `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(loc)}&zoom=${zoom}&size=${HOUSE_VIEW_IMAGE_SIZE}&scale=2&maptype=satellite${marker}&key=${key}`;
}

/**
 * Aimed street photo when the outdoor panorama is within GOOD_STREET_RADIUS_M of a rooftop or a Places hit.
 * No satellite image. Null when there is no usable front photo, or metadata failed and should be retried.
 */
export function aimedView(point: HousePoint, meta: StreetViewMeta, key: string): AimedPicture | null {
  if (point.locationType !== "ROOFTOP" && point.locationType !== "PLACE") return null;
  if (!meta.pano) return null;
  if (distanceMeters(meta.pano.lat, meta.pano.lng, point.lat, point.lng) > GOOD_STREET_RADIUS_M) return null;
  const heading = bearingDegrees(meta.pano.lat, meta.pano.lng, point.lat, point.lng);
  return { url: aimedStreetViewUrl(meta.pano.id, heading, key), metadataStatus: "OK", precision: "exact" };
}

export type StreetPhotoDecision =
  | { action: "photo"; url: string; viewpoint: { lat: number; lng: number }; distanceM: number }
  | { action: "none"; viewpoint: { lat: number; lng: number } | null; distanceM: number | null }
  | { action: "retry" };

/**
 * A Street View photo only for a rooftop or an accepted Places hit whose outdoor panorama is within 30m.
 * Anything else is no photo (`none`), which the caller caches. `retry` is a metadata failure and is not cached.
 * `address` is unused; it remains so older callers keep the same signature via housePicture.
 */
export function streetPhoto(choice: HouseChoice, meta: StreetViewMeta | null, key: string): StreetPhotoDecision {
  if (choice.source !== "geocode" && choice.source !== "places") {
    return { action: "none", viewpoint: null, distanceM: null };
  }
  const precise = choice.point.locationType === "ROOFTOP" || choice.point.locationType === "PLACE";
  const viewpoint = { lat: choice.point.lat, lng: choice.point.lng };
  if (!precise) return { action: "none", viewpoint, distanceM: null };
  if (!meta) return { action: "retry" };
  if (meta.pano) {
    const distanceM = distanceMeters(meta.pano.lat, meta.pano.lng, choice.point.lat, choice.point.lng);
    if (distanceM <= GOOD_STREET_RADIUS_M) {
      const heading = bearingDegrees(meta.pano.lat, meta.pano.lng, choice.point.lat, choice.point.lng);
      return { action: "photo", url: aimedStreetViewUrl(meta.pano.id, heading, key), viewpoint, distanceM };
    }
    return { action: "none", viewpoint, distanceM };
  }
  if (!meta.noPano) return { action: "retry" };
  return { action: "none", viewpoint, distanceM: null };
}

/**
 * The Street View photo from streetPhoto, or null when there is nothing to show.
 * Coarse points and satellite images are not photos.
 */
export function housePicture(choice: HouseChoice, meta: StreetViewMeta | null, key: string, _address = ""): AimedPicture | null {
  void _address;
  const decision = streetPhoto(choice, meta, key);
  if (decision.action !== "photo") return null;
  return { url: decision.url, metadataStatus: "OK", precision: "exact" };
}

/** One line when a precise point had no panorama close enough to be the front of the house. */
export function unclearStreetFallback(locationType: string, distanceM: number | null, key?: string): string {
  const distance = distanceM == null ? "none" : String(Math.round(distanceM));
  return houseViewFallback(`no clear street view location_type=${locationType} distance_m=${distance}`, key);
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
