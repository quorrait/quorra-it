// Signed-in only. Each address is fetched from Google at most once and kept in the private house-views bucket.
// Needs GOOGLE_MAPS_API_KEY and migration 0061_house_view_cache.sql.
// SearchDestinations (Geocoding API v4) is the lookup. It is billed on the Geocoding SKU.
// v3 geocoding is used only when that call errors. Places is not called.
// An address with no city, state, or ZIP gets the business city and state appended.
// A photo is the nearest Google Street View panorama within 30m, or within 50m if that misses.
// A house set back from the road then tries a Google panorama within 30m of a navigation point, if it is within 120m of the house.
// With no usable panorama, a hybrid map with a pin is returned for an entrance or rooftop target.
// A route, a grounds result, or a formatted address with no matching street number is 204.
// Cache keys are v10. JWT checking stays ON.
// The key stays on the server. Storage and the miss table use the service role.
import { accountOwner, admin, corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import {
  CURB_FOV_MIN,
  CURB_MAX_ACCESS_POINTS,
  CURB_PANO_RADIUS_M,
  GOOD_STREET_RADIUS_M,
  HOUSE_VIEW_BUCKET,
  HOUSE_VIEW_MISS_WINDOW_SECONDS,
  HOUSE_VIEW_PRECISION_HEADER,
  HOUSE_VIEW_VIEWPOINT_HEADER,
  MARKER_MAP,
  MARKER_NONE,
  addressHasLocality,
  addressKey,
  aimedStreetViewUrl,
  bearingDegrees,
  businessLocality,
  chooseDestinationTarget,
  chooseGeocodeTarget,
  curbPanoNear,
  destinationsOk,
  destinationsSearchRequest,
  distanceMeters,
  formatLatLng,
  geocodeDefinitive,
  geocodeUrl,
  googleOutcome,
  googlePanoNear,
  googleStatusFallback,
  houseViewFallback,
  hybridMapUrl,
  imagePath,
  markerPath,
  metadataUrl,
  missingObject,
  missAllowed,
  normalizeAddress,
  parseStreetViewMetadata,
  parseViewpoint,
  pointPath,
  precisionFromMarker,
  qualifyAddress,
  readMarker,
  streetViewFov,
  STREET_VIEW_RADIUS_M,
  type HouseTarget,
  type HouseViewPrecision,
  type OutdoorPano,
} from "../_shared/houseView.ts";

const EXPOSE_HEADERS = `${HOUSE_VIEW_PRECISION_HEADER}, ${HOUSE_VIEW_VIEWPOINT_HEADER}`;

function imageResponse(bytes: Uint8Array, contentType: string, precision: HouseViewPrecision, viewpoint: string | null): Response {
  return new Response(bytes, {
    headers: {
      ...corsHeaders,
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=86400",
      [HOUSE_VIEW_PRECISION_HEADER]: precision,
      "Access-Control-Expose-Headers": EXPOSE_HEADERS,
      ...(viewpoint ? { [HOUSE_VIEW_VIEWPOINT_HEADER]: viewpoint } : {}),
    },
  });
}

/** No usable front photo. The app shows a placeholder instead of a bad image. */
function noneResponse(viewpoint: string | null): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...corsHeaders,
      "Cache-Control": "private, max-age=86400",
      [HOUSE_VIEW_PRECISION_HEADER]: "none",
      "Access-Control-Expose-Headers": EXPOSE_HEADERS,
      ...(viewpoint ? { [HOUSE_VIEW_VIEWPOINT_HEADER]: viewpoint } : {}),
    },
  });
}

function mediaType(header: string | null): string {
  const type = (header ?? "").split(";")[0].trim().toLowerCase();
  return type.startsWith("image/") ? type : "image/jpeg";
}

async function download(path: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const { data, error } = await admin().storage.from(HOUSE_VIEW_BUCKET).download(path);
  if (error) {
    if (await missingObject(error)) return null;
    console.error(error);
    throw new HttpError(500, "Server error");
  }
  if (!data) return null;
  return { bytes: new Uint8Array(await data.arrayBuffer()), type: data.type || "image/jpeg" };
}

async function upload(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await admin().storage.from(HOUSE_VIEW_BUCKET).upload(path, new Blob([bytes], { type: contentType }), {
    contentType,
    upsert: true,
  });
  if (error) {
    console.error(error);
    throw new HttpError(500, "Server error");
  }
}

const MAX_GOOGLE_ERROR_BYTES = 4096;

/** Google puts status on a JSON body. A failed response can be HTML, so only a short body is parsed. */
async function googleJson(res: Response): Promise<unknown> {
  if (!res.ok) {
    const length = Number(res.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_GOOGLE_ERROR_BYTES) {
      await res.body?.cancel();
      return null;
    }
    const text = await res.text();
    if (text.length > MAX_GOOGLE_ERROR_BYTES) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return res.json().catch(() => null);
}

type GoogleFetch = {
  body: unknown;
  httpStatus: number;
  /** HTTP 2xx and a usable status. A logged failure is not ok. */
  ok: boolean;
};

/** Geocoding response. A transport error or a non-OK status is logged once and is not ok. */
async function geocodeHouse(address: string, key: string): Promise<GoogleFetch> {
  let res: Response;
  try {
    res = await fetch(geocodeUrl(address, key), { cache: "no-store" });
  } catch {
    console.error(houseViewFallback("geocode fetch failed"));
    return { body: null, httpStatus: 0, ok: false };
  }
  const body = await googleJson(res);
  const statusLine = googleStatusFallback("geocode", res.status, body, key);
  if (statusLine) console.error(statusLine);
  return { body, httpStatus: res.status, ok: statusLine == null };
}

/** SearchDestinations. A transport error or a non-2xx body is not ok, so v3 geocoding can run. */
async function destinationsHouse(address: string, key: string): Promise<GoogleFetch> {
  const request = destinationsSearchRequest(address, key);
  let res: Response;
  try {
    res = await fetch(request.url, {
      method: "POST",
      cache: "no-store",
      headers: request.headers,
      body: JSON.stringify(request.body),
    });
  } catch {
    console.error(houseViewFallback("destinations fetch failed"));
    return { body: null, httpStatus: 0, ok: false };
  }
  const body = await googleJson(res);
  if (!destinationsOk(res.status, body)) {
    console.error(houseViewFallback(`destinations HTTP ${res.status}`, key));
    return { body, httpStatus: res.status, ok: false };
  }
  return { body, httpStatus: res.status, ok: true };
}

type MetadataFetch = {
  meta: ReturnType<typeof parseStreetViewMetadata>;
  httpStatus: number;
  body: unknown;
};

/** Nearest outdoor panorama to the house. Null when the request itself failed. */
async function outdoorMetadata(lat: number, lng: number, key: string, radiusMeters: number): Promise<MetadataFetch | null> {
  let res: Response;
  try {
    res = await fetch(metadataUrl(formatLatLng(lat, lng), key, radiusMeters), { cache: "no-store" });
  } catch {
    console.error(houseViewFallback("metadata fetch failed"));
    return null;
  }
  const body = await googleJson(res);
  if (!res.ok) return { meta: parseStreetViewMetadata({ status: "UNKNOWN_ERROR" }), httpStatus: res.status, body };
  return { meta: parseStreetViewMetadata(body), httpStatus: res.status, body };
}

/** One row per cache miss. Old rows for this user are dropped so the hour window can slide. */
async function chargeMiss(userId: string): Promise<void> {
  const db = admin();
  const since = new Date(Date.now() - HOUSE_VIEW_MISS_WINDOW_SECONDS * 1000).toISOString();
  const pruned = await db.from("house_view_misses").delete().eq("user_id", userId).lt("created_at", since);
  if (pruned.error) console.error(pruned.error);
  const { count, error } = await db.from("house_view_misses")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", since);
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  if (!missAllowed(count ?? 0)) throw new HttpError(429, "Too many requests. Please wait and try again.");
  const { error: ins } = await db.from("house_view_misses").insert({ user_id: userId });
  if (ins) { console.error(ins); throw new HttpError(500, "Server error"); }
}

async function storedViewpoint(hash: string): Promise<string | null> {
  const file = await download(pointPath(hash));
  if (!file) return null;
  const text = new TextDecoder().decode(file.bytes).trim();
  return parseViewpoint(text) ? text : null;
}

async function storeViewpoint(hash: string, viewpoint: { lat: number; lng: number } | null): Promise<void> {
  if (!viewpoint) {
    const removed = await admin().storage.from(HOUSE_VIEW_BUCKET).remove([pointPath(hash)]);
    if (removed.error && !(await missingObject(removed.error))) console.error(removed.error);
    return;
  }
  await upload(pointPath(hash), new TextEncoder().encode(formatLatLng(viewpoint.lat, viewpoint.lng)), "text/plain");
}

async function rememberNone(hash: string, viewpoint: { lat: number; lng: number } | null): Promise<void> {
  await upload(markerPath(hash), new TextEncoder().encode(MARKER_NONE), "text/plain");
  await storeViewpoint(hash, viewpoint);
}

/** A street with no city, state, or ZIP is geocoded in the business's city. */
async function addressForGeocode(userId: string, address: string): Promise<string> {
  if (addressHasLocality(address)) return address;
  const ownerId = await accountOwner(userId);
  const { data, error } = await admin().from("business").select("address, state").eq("owner_id", ownerId).maybeSingle();
  if (error) {
    console.error(error);
    throw new HttpError(500, "Server error");
  }
  const row = data as { address?: unknown; state?: unknown } | null;
  const loc = businessLocality(
    typeof row?.address === "string" ? row.address : null,
    typeof row?.state === "string" ? row.state : null,
  );
  return normalizeAddress(qualifyAddress(address, loc.city, loc.state));
}

/** Null when metadata could not be reached. A null pano is a real miss. */
async function nearestStreetPano(target: HouseTarget, key: string): Promise<OutdoorPano | null | "fail"> {
  const close = await outdoorMetadata(target.lat, target.lng, key, GOOD_STREET_RADIUS_M);
  if (close) {
    const near = googlePanoNear(close.meta.pano, target, GOOD_STREET_RADIUS_M);
    if (near) return near;
  }
  const wider = await outdoorMetadata(target.lat, target.lng, key, STREET_VIEW_RADIUS_M);
  if (!close && !wider) return "fail";
  if (!wider) return null;
  return googlePanoNear(wider.meta.pano, target, STREET_VIEW_RADIUS_M);
}

/**
 * Second chance for a house set back from the road: no Google panorama is within 50m of the house, but Street View
 * runs along the road. Look near each navigation (road access) point for a panorama within CURB_PANO_RADIUS_M, and keep it
 * only if it is within CURB_HOUSE_MAX_M of the house. Null is a real miss. "fail" is a metadata error and is not cached.
 */
async function curbStreetPano(target: HouseTarget, key: string): Promise<OutdoorPano | null | "fail"> {
  let failed = false;
  for (const access of target.navigation.slice(0, CURB_MAX_ACCESS_POINTS)) {
    const found = await outdoorMetadata(access.lat, access.lng, key, CURB_PANO_RADIUS_M);
    if (!found) { failed = true; continue; }
    const pano = curbPanoNear(found.meta.pano, access, target);
    if (pano) return pano;
  }
  return failed ? "fail" : null;
}

async function fetchPicture(url: string): Promise<{ bytes: Uint8Array; type: string } | "none" | "fail"> {
  let img: Response;
  try {
    img = await fetch(url, { cache: "no-store" });
  } catch {
    console.error("house-view picture fetch failed");
    return "fail";
  }
  const outcome = googleOutcome("OK", img.ok, img.status);
  if (outcome.action === "fail") {
    await img.body?.cancel();
    return "fail";
  }
  if (outcome.action !== "image" || outcome.marker === "satellite") {
    await img.body?.cancel();
    return "none";
  }
  const bytes = new Uint8Array(await img.arrayBuffer());
  if (bytes.byteLength === 0) return "fail";
  return { bytes, type: mediaType(img.headers.get("Content-Type")) };
}

async function storeImage(
  hash: string,
  bytes: Uint8Array,
  type: string,
  viewpoint: { lat: number; lng: number },
  marker: typeof MARKER_MAP | null,
): Promise<void> {
  await upload(imagePath(hash), bytes, type);
  await storeViewpoint(hash, viewpoint);
  if (marker) {
    await upload(markerPath(hash), new TextEncoder().encode(marker), "text/plain");
    return;
  }
  const removed = await admin().storage.from(HOUSE_VIEW_BUCKET).remove([markerPath(hash)]);
  if (removed.error && !(await missingObject(removed.error))) console.error(removed.error);
}

handler(async (req) => {
  const user = await requireUser(req);
  const raw = normalizeAddress(new URL(req.url).searchParams.get("address") ?? "");
  if (raw.length < 6) throw new HttpError(400, "Enter a full address");
  const address = await addressForGeocode(user.id, raw);
  if (address.length < 6) throw new HttpError(400, "Enter a full address");
  const hash = await addressKey(address);

  const cached = await download(imagePath(hash));
  if (cached && cached.bytes.byteLength > 0) {
    const markerFile = await download(markerPath(hash));
    const stored = markerFile ? readMarker(new TextDecoder().decode(markerFile.bytes)) : null;
    return imageResponse(cached.bytes, mediaType(cached.type), precisionFromMarker(stored), await storedViewpoint(hash));
  }

  const markerFile = await download(markerPath(hash));
  if (markerFile && readMarker(new TextDecoder().decode(markerFile.bytes)) === "none") {
    return noneResponse(await storedViewpoint(hash));
  }

  const key = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) return json({ error: "not_configured" }, 501);

  await chargeMiss(user.id);

  const found = await destinationsHouse(address, key);
  let target: HouseTarget | null = null;
  if (found.ok) {
    target = chooseDestinationTarget(address, found.body);
    if (!target) {
      console.error(houseViewFallback("no destination", key));
      try { await rememberNone(hash, null); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
      return noneResponse(null);
    }
  } else {
    const geocoded = await geocodeHouse(address, key);
    target = chooseGeocodeTarget(geocoded.body);
    if (!target) {
      if (!geocodeDefinitive(geocoded.httpStatus, geocoded.body)) throw new HttpError(502, "Could not load the picture");
      console.error(houseViewFallback("no rooftop", key));
      try { await rememberNone(hash, null); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
      return noneResponse(null);
    }
  }

  let pano = await nearestStreetPano(target, key);
  if (pano === "fail") throw new HttpError(502, "Could not load the picture");
  let curb = false;
  if (!pano) {
    const found = await curbStreetPano(target, key);
    if (found === "fail") throw new HttpError(502, "Could not load the picture");
    if (found) { pano = found; curb = true; }
  }
  const viewpoint = { lat: target.lat, lng: target.lng };
  const viewpointText = formatLatLng(target.lat, target.lng);
  let pictureUrl: string;
  let precision: HouseViewPrecision = "exact";
  if (pano) {
    const meters = distanceMeters(pano.lat, pano.lng, target.lat, target.lng);
    pictureUrl = aimedStreetViewUrl(pano.id, bearingDegrees(pano.lat, pano.lng, target.lat, target.lng), key, streetViewFov(meters, curb ? CURB_FOV_MIN : undefined));
  } else if (target.pin) {
    pictureUrl = hybridMapUrl(target.lat, target.lng, key, true);
    precision = "map";
  } else {
    try { await rememberNone(hash, viewpoint); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
    return noneResponse(viewpointText);
  }

  const picture = await fetchPicture(pictureUrl);
  if (picture === "fail") throw new HttpError(502, "Could not load the picture");
  if (picture === "none") {
    try { await rememberNone(hash, viewpoint); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
    return noneResponse(viewpointText);
  }
  try {
    await storeImage(hash, picture.bytes, picture.type, viewpoint, precision === "map" ? MARKER_MAP : null);
  } catch (e) {
    console.error(e instanceof HttpError ? e.message : "house-view store failed");
  }
  return imageResponse(picture.bytes, picture.type, precision, viewpointText);
});
