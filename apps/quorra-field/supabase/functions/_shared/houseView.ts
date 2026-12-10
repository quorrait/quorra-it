/** Address key and Google fallback rules. The house-view function and the unit tests both use this file. */

export const HOUSE_VIEW_BUCKET = "house-views";
export const HOUSE_VIEW_MISS_LIMIT = 60;
export const HOUSE_VIEW_MISS_WINDOW_SECONDS = 60 * 60;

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

/** Trim, lowercase, and collapse whitespace. The cache key is the SHA-256 of this string. */
export function normalizeAddress(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").slice(0, MAX_ADDRESS);
}

export async function addressKey(normalized: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalized));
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

export function metadataUrl(address: string, key: string): string {
  const loc = encodeURIComponent(address);
  return `https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}&source=outdoor&key=${key}`;
}

/** Street View when metadata is OK. Any other status uses the satellite map, same as before the cache. */
export function pictureRequest(address: string, metadataStatus: string | undefined, key: string): { url: string; marker: "satellite" | null } {
  const loc = encodeURIComponent(address);
  if (metadataStatus === "OK") {
    return {
      url: `https://maps.googleapis.com/maps/api/streetview?size=640x360&location=${loc}&fov=80&source=outdoor&key=${key}`,
      marker: null,
    };
  }
  return {
    url: `https://maps.googleapis.com/maps/api/staticmap?center=${loc}&zoom=19&size=640x360&maptype=satellite&key=${key}`,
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
