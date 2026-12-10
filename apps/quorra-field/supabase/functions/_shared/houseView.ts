/** Address key, camera aim, and Google fallback rules. The house-view function and the unit tests both use this file. */

export const HOUSE_VIEW_BUCKET = "house-views";
export const HOUSE_VIEW_MISS_LIMIT = 60;
export const HOUSE_VIEW_MISS_WINDOW_SECONDS = 60 * 60;

/**
 * v1 was the address alone and aimed the camera down the road.
 * v2 stored the street-level photo when geocoding did not place the house.
 * v3 keys are `v3|` plus the address, so those fallback images are left unused.
 */
export const HOUSE_VIEW_CACHE_VERSION = "v3";

/** 16:9, same frame the app shows. Street View Static API caps the width at 640 and has no scale parameter. */
export const HOUSE_VIEW_IMAGE_SIZE = "640x360";

/** An outdoor panorama farther than this from the rooftop is not a photo of that house. */
export const STREET_VIEW_RADIUS_M = 50;

/**
 * About 65° frames a single-family front from the curb.
 * The API default of 90° takes in the street and the neighbors.
 */
export const STREET_VIEW_FOV = 65;

/** A few degrees up puts the door and the facade in frame instead of the pavement. */
export const STREET_VIEW_PITCH = 5;

/** One roof. Zoom 19 is the whole lot, used when the point is only interpolated. */
export const ROOFTOP_SATELLITE_ZOOM = 20;
export const INTERPOLATED_SATELLITE_ZOOM = 19;

/** Written beside the jpeg when Street View had no photo and the satellite image was stored. */
export const MARKER_SATELLITE = "no street view, used satellite";
/** Written alone when Google had no picture to store. */
export const MARKER_NONE = "none";

const MAX_ADDRESS = 200;
const TRANSIENT_METADATA = new Set(["OVER_QUERY_LIMIT", "REQUEST_DENIED", "UNKNOWN_ERROR"]);

export type HouseViewMarker = "satellite" | "none";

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
  if (value === MARKER_NONE) return "none";
  return null;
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

/** Address lookup used when geocoding cannot place the house. Unchanged from the road-aimed photo. */
export function pictureRequest(address: string, metadataStatus: string | undefined, key: string): { url: string; marker: "satellite" | null } {
  const loc = encodeURIComponent(address);
  if (metadataStatus === "OK") {
    return {
      url: `https://maps.googleapis.com/maps/api/streetview?size=${HOUSE_VIEW_IMAGE_SIZE}&location=${loc}&fov=80&source=outdoor&key=${key}`,
      marker: null,
    };
  }
  return {
    url: `https://maps.googleapis.com/maps/api/staticmap?center=${loc}&zoom=19&size=${HOUSE_VIEW_IMAGE_SIZE}&maptype=satellite&key=${key}`,
    marker: "satellite",
  };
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

export type HouseLocationType = "ROOFTOP" | "RANGE_INTERPOLATED";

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

export function geocodeUrl(address: string, key: string): string {
  return `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${key}`;
}

/**
 * Exact rooftop first, then a range-interpolated point.
 * A partial match or a coarse center can be a different building, so the caller keeps the older address photo.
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

/** Street photo by panorama id. Heading is the compass bearing from that camera to the house. */
export function aimedStreetViewUrl(panoId: string, heading: number, key: string): string {
  const pano = encodeURIComponent(panoId);
  const aim = compassHeading(heading);
  return `https://maps.googleapis.com/maps/api/streetview?size=${HOUSE_VIEW_IMAGE_SIZE}&pano=${pano}&heading=${aim}&fov=${STREET_VIEW_FOV}&pitch=${STREET_VIEW_PITCH}&key=${key}`;
}

export function satelliteZoom(locationType: HouseLocationType): number {
  return locationType === "ROOFTOP" ? ROOFTOP_SATELLITE_ZOOM : INTERPOLATED_SATELLITE_ZOOM;
}

/** Satellite centered on the house, with a marker. scale=2 is supported on the Maps Static API. */
export function rooftopSatelliteUrl(lat: number, lng: number, zoom: number, key: string): string {
  const loc = formatLatLng(lat, lng);
  const marker = encodeURIComponent(`color:red|${loc}`);
  return `https://maps.googleapis.com/maps/api/staticmap?center=${encodeURIComponent(loc)}&zoom=${zoom}&size=${HOUSE_VIEW_IMAGE_SIZE}&scale=2&maptype=satellite&markers=${marker}&key=${key}`;
}

/**
 * Aimed street photo when an outdoor panorama is close enough.
 * Satellite on the house when Google says there is none.
 * Null when the metadata call failed and should be retried rather than cached.
 */
export function aimedView(point: HousePoint, meta: StreetViewMeta, key: string): AimedPicture | null {
  if (meta.pano) {
    const heading = bearingDegrees(meta.pano.lat, meta.pano.lng, point.lat, point.lng);
    return { url: aimedStreetViewUrl(meta.pano.id, heading, key), metadataStatus: "OK" };
  }
  if (!meta.noPano) return null;
  const metadataStatus = meta.status && meta.status !== "OK" ? meta.status : "ZERO_RESULTS";
  return {
    url: rooftopSatelliteUrl(point.lat, point.lng, satelliteZoom(point.locationType), key),
    metadataStatus,
  };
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
