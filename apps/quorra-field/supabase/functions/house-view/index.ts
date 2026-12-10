// Signed-in only. Each address is fetched from Google at most once and kept in the private house-views bucket.
// Needs GOOGLE_MAPS_API_KEY and migration 0061_house_view_cache.sql.
// The "Dispatch house view" key allows Street View Static API, Geocoding, and Places API (New).
// An address with no city, state, or ZIP gets the business city and state appended before geocoding.
// Geocoding is biased to the US. A photo is returned only for a rooftop or a Places street_address/premise
// whose outdoor panorama is within 30m. Otherwise the response is 204 with X-House-View-Precision: none.
// Satellite images are not requested. Cache keys are v7. Deploy with JWT checking ON.
// The key stays on the server. Storage and the miss table use the service role.
import { accountOwner, admin, corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import {
  GOOD_STREET_RADIUS_M,
  HOUSE_VIEW_BUCKET,
  HOUSE_VIEW_MISS_WINDOW_SECONDS,
  HOUSE_VIEW_PRECISION_HEADER,
  HOUSE_VIEW_VIEWPOINT_HEADER,
  MARKER_NONE,
  addressHasLocality,
  addressKey,
  businessLocality,
  chooseHousePoint,
  formatLatLng,
  geocodeDefinitive,
  geocodePointFallback,
  geocodeUrl,
  googleOutcome,
  googleStatusFallback,
  houseViewFallback,
  imagePath,
  markerPath,
  metadataUrl,
  missingObject,
  missAllowed,
  normalizeAddress,
  parseStreetViewMetadata,
  parseViewpoint,
  pickHousePoint,
  placesDecision,
  placesPointFallback,
  placesSearchRequest,
  placesStatusFallback,
  pointPath,
  precisionFromMarker,
  qualifyAddress,
  readMarker,
  streetPhoto,
  unclearStreetFallback,
  type HouseViewPrecision,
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

/** Places Text Search. Called only when Geocoding has no rooftop or range-interpolated point. */
async function placesHouse(address: string, key: string): Promise<GoogleFetch> {
  const request = placesSearchRequest(address, key);
  let res: Response;
  try {
    res = await fetch(request.url, {
      method: "POST",
      cache: "no-store",
      headers: request.headers,
      body: JSON.stringify(request.body),
    });
  } catch {
    console.error(houseViewFallback("places fetch failed"));
    return { body: null, httpStatus: 0, ok: false };
  }
  const body = await googleJson(res);
  const statusLine = placesStatusFallback(res.status, body, key);
  if (statusLine) console.error(statusLine);
  return { body, httpStatus: res.status, ok: statusLine == null };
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

function rooftopOnly(body: unknown): boolean {
  return pickHousePoint(body)?.locationType === "ROOFTOP";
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

  const geocoded = await geocodeHouse(address, key);
  const rooftop = rooftopOnly(geocoded.body);
  if (geocoded.ok && !rooftop) console.error(geocodePointFallback(geocoded.body, key));

  let placesBody: unknown | null = null;
  let placesOk = true;
  if (!rooftop) {
    const placed = await placesHouse(address, key);
    placesOk = placed.ok;
    if (placed.ok) {
      placesBody = placed.body;
      if (!placesDecision(address, placed.body).point) console.error(placesPointFallback(address, placed.body, key));
    }
  }

  const choice = chooseHousePoint(address, geocoded.body, placesBody);
  if (choice.source === "none") {
    if (!geocodeDefinitive(geocoded.httpStatus, geocoded.body) || !placesOk) {
      throw new HttpError(502, "Could not load the picture");
    }
    console.error(houseViewFallback("no point", key));
    try { await rememberNone(hash, null); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
    return noneResponse(null);
  }

  const near = await outdoorMetadata(choice.point.lat, choice.point.lng, key, GOOD_STREET_RADIUS_M);
  if (!near) throw new HttpError(502, "Could not load the picture");
  const decision = streetPhoto(choice, near.meta, key);
  if (decision.action === "retry") {
    console.error(
      googleStatusFallback("metadata", near.httpStatus, near.body, key)
        ?? houseViewFallback(`metadata status=${near.meta.status ?? "missing"}`, key),
    );
    throw new HttpError(502, "Could not load the picture");
  }
  if (decision.action === "none") {
    console.error(unclearStreetFallback(choice.point.locationType, decision.distanceM, key));
    const viewpoint = decision.viewpoint ? formatLatLng(decision.viewpoint.lat, decision.viewpoint.lng) : null;
    try { await rememberNone(hash, decision.viewpoint); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
    return noneResponse(viewpoint);
  }

  let img: Response;
  try {
    img = await fetch(decision.url, { cache: "no-store" });
  } catch {
    console.error("house-view picture fetch failed");
    throw new HttpError(502, "Could not load the picture");
  }

  const outcome = googleOutcome("OK", img.ok, img.status);
  const viewpoint = formatLatLng(decision.viewpoint.lat, decision.viewpoint.lng);
  if (outcome.action === "none" || (outcome.action === "image" && outcome.marker === "satellite")) {
    await img.body?.cancel();
    try { await rememberNone(hash, decision.viewpoint); } catch (e) { console.error(e instanceof HttpError ? e.message : "house-view store failed"); }
    return noneResponse(viewpoint);
  }
  if (outcome.action === "fail") {
    await img.body?.cancel();
    throw new HttpError(502, "Could not load the picture");
  }

  const bytes = new Uint8Array(await img.arrayBuffer());
  if (bytes.byteLength === 0) throw new HttpError(502, "Could not load the picture");
  const type = mediaType(img.headers.get("Content-Type"));
  try {
    await upload(imagePath(hash), bytes, type);
    await storeViewpoint(hash, decision.viewpoint);
    const removed = await admin().storage.from(HOUSE_VIEW_BUCKET).remove([markerPath(hash)]);
    if (removed.error && !(await missingObject(removed.error))) console.error(removed.error);
  } catch (e) {
    console.error(e instanceof HttpError ? e.message : "house-view store failed");
  }
  return imageResponse(bytes, type, "exact", viewpoint);
});
