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
