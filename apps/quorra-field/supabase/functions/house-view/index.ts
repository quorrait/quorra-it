// Signed-in only. Each address is fetched from Google at most once and kept in the private house-views bucket.
// Needs GOOGLE_MAPS_API_KEY and migration 0061_house_view_cache.sql.
// The "Dispatch house view" key allows Street View Static API and Maps Static API.
// Also enable the Geocoding API and add it to that key. Until then, the photo falls back to the older street-level shot.
// Cache keys are v3, so street-level fallback images stored under v2 are not reused. Deploy with JWT checking ON.
// The key stays on the server. Storage and the miss table use the service role.
import { admin, corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import {
  HOUSE_VIEW_BUCKET,
  HOUSE_VIEW_MISS_WINDOW_SECONDS,
  MARKER_NONE,
  MARKER_SATELLITE,
  STREET_VIEW_RADIUS_M,
  addressKey,
  aimedView,
  formatLatLng,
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
  pickHousePoint,
  pictureRequest,
  readMarker,
} from "../_shared/houseView.ts";

function imageResponse(bytes: Uint8Array, contentType: string): Response {
  return new Response(bytes, {
    headers: { ...corsHeaders, "Content-Type": contentType, "Cache-Control": "private, max-age=86400" },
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

/** Rooftop, or a range-interpolated point. Null when Geocoding is off, denied, or has no precise hit. */
async function geocodeHouse(address: string, key: string) {
  let res: Response;
  try {
    res = await fetch(geocodeUrl(address, key), { cache: "no-store" });
  } catch {
    console.error(houseViewFallback("geocode fetch failed"));
    return null;
  }
  const body = await googleJson(res);
  const statusLine = googleStatusFallback("geocode", res.status, body, key);
  if (statusLine) {
    console.error(statusLine);
    return null;
  }
  const point = pickHousePoint(body);
  if (!point) console.error(geocodePointFallback(body, key));
  return point;
}

type MetadataFetch = {
  meta: ReturnType<typeof parseStreetViewMetadata>;
  httpStatus: number;
  body: unknown;
};

/** Nearest outdoor panorama to the house. Null when the request itself failed. */
async function outdoorMetadata(lat: number, lng: number, key: string): Promise<MetadataFetch | null> {
  let res: Response;
  try {
    res = await fetch(metadataUrl(formatLatLng(lat, lng), key, STREET_VIEW_RADIUS_M), { cache: "no-store" });
  } catch {
    console.error(houseViewFallback("metadata fetch failed"));
    return null;
  }
  const body = await googleJson(res);
  if (!res.ok) return { meta: parseStreetViewMetadata({ status: "UNKNOWN_ERROR" }), httpStatus: res.status, body };
  return { meta: parseStreetViewMetadata(body), httpStatus: res.status, body };
}

type AddressMetadata = {
  status: string | undefined;
  httpStatus: number;
  body: unknown;
};

/** Address metadata. Same statuses as before geocoding, including a satellite try when the call errors. */
async function addressMetadata(address: string, key: string): Promise<AddressMetadata> {
  let metaRes: Response;
  try {
    metaRes = await fetch(metadataUrl(address, key), { cache: "no-store" });
  } catch {
    console.error(houseViewFallback("metadata fetch failed"));
    throw new HttpError(502, "Could not load the picture");
  }
  const body = await googleJson(metaRes);
  if (!metaRes.ok) return { status: "UNKNOWN_ERROR", httpStatus: metaRes.status, body };
  const status = body && typeof body === "object" && typeof (body as { status?: unknown }).status === "string"
    ? (body as { status: string }).status
    : undefined;
  return { status, httpStatus: metaRes.status, body };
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

handler(async (req) => {
  const user = await requireUser(req);
  const address = normalizeAddress(new URL(req.url).searchParams.get("address") ?? "");
  if (address.length < 6) throw new HttpError(400, "Enter a full address");
  const hash = await addressKey(address);

  const cached = await download(imagePath(hash));
  if (cached && cached.bytes.byteLength > 0) return imageResponse(cached.bytes, mediaType(cached.type));

  const markerFile = await download(markerPath(hash));
  if (markerFile && readMarker(new TextDecoder().decode(markerFile.bytes)) === "none") {
    throw new HttpError(404, "No picture for that address");
  }

  const key = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) return json({ error: "not_configured" }, 501);

  await chargeMiss(user.id);

  const point = await geocodeHouse(address, key);
  let pictureUrl: string;
  let metaStatus: string | undefined;
  if (point) {
    const fetched = await outdoorMetadata(point.lat, point.lng, key);
    if (!fetched) throw new HttpError(502, "Could not load the picture");
    const aimed = aimedView(point, fetched.meta, key);
    if (!aimed) {
      console.error(
        googleStatusFallback("metadata", fetched.httpStatus, fetched.body, key)
          ?? houseViewFallback(`metadata status=${fetched.meta.status ?? "missing"}`, key),
      );
      throw new HttpError(502, "Could not load the picture");
    }
    if (aimed.metadataStatus !== "OK") {
      console.error(
        googleStatusFallback("satellite", fetched.httpStatus, fetched.body, key)
          ?? houseViewFallback(
            `satellite no panorama HTTP ${fetched.httpStatus} status=${fetched.meta.status ?? "missing"} error_message=`,
            key,
          ),
      );
    }
    pictureUrl = aimed.url;
    metaStatus = aimed.metadataStatus;
  } else {
    const fetched = await addressMetadata(address, key);
    metaStatus = fetched.status;
    const picture = pictureRequest(address, metaStatus, key);
    pictureUrl = picture.url;
    if (picture.marker === "satellite") {
      console.error(
        googleStatusFallback("satellite", fetched.httpStatus, fetched.body, key)
          ?? houseViewFallback(`satellite status=${metaStatus ?? "missing"}`, key),
      );
    }
  }

  let img: Response;
  try {
    img = await fetch(pictureUrl, { cache: "no-store" });
  } catch {
    console.error("house-view picture fetch failed");
    throw new HttpError(502, "Could not load the picture");
  }

  const outcome = googleOutcome(metaStatus, img.ok, img.status);
  if (outcome.action === "none") {
    await img.body?.cancel();
    await upload(markerPath(hash), new TextEncoder().encode(MARKER_NONE), "text/plain");
    throw new HttpError(404, "No picture for that address");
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
    if (outcome.marker === "satellite") {
      await upload(markerPath(hash), new TextEncoder().encode(MARKER_SATELLITE), "text/plain");
    } else {
      const removed = await admin().storage.from(HOUSE_VIEW_BUCKET).remove([markerPath(hash)]);
      if (removed.error && !(await missingObject(removed.error))) console.error(removed.error);
    }
  } catch (e) {
    console.error(e instanceof HttpError ? e.message : "house-view store failed");
  }
  return imageResponse(bytes, type);
});
