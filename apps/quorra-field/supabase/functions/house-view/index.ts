// Signed-in only. Each address is fetched from Google at most once and kept in the private house-views bucket.
// Needs GOOGLE_MAPS_API_KEY and migration 0061_house_view_cache.sql.
// The "Dispatch house view" key allows Street View Static API, Maps Static API, Geocoding, and Places API (New).
// Lookup: a rooftop or range-interpolated geocode, then Places Text Search (up to 5), then an aimed Street View photo.
// An imprecise point looks for an outdoor panorama at 50m, then 100m, and aims across the street at the houses.
// Satellite with no pin is only used when that search finds no panorama. A precise point with no panorama keeps the pin.
// X-House-View-Precision is exact or approximate. The address-based Street View photo is not used.
// Cache keys are v6. Deploy with JWT checking ON.
// The key stays on the server. Storage and the miss table use the service role.
import { admin, corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import {
  HOUSE_VIEW_BUCKET,
  HOUSE_VIEW_MISS_WINDOW_SECONDS,
  HOUSE_VIEW_PRECISION_HEADER,
  MARKER_APPROXIMATE,
  MARKER_NONE,
  MARKER_SATELLITE,
  STREET_VIEW_RADIUS_M,
  addressKey,
  chooseHousePoint,
  coarseSatelliteFallback,
  formatLatLng,
  geocodeDefinitive,
  geocodePointFallback,
  geocodeUrl,
  googleOutcome,
  googleStatusFallback,
  housePicture,
  houseViewFallback,
  imagePath,
  markerPath,
  metadataUrl,
  missingObject,
  missAllowed,
  nextOutdoorRadius,
  normalizeAddress,
  parseStreetViewMetadata,
  pickHousePoint,
  placesDecision,
  placesPointFallback,
  placesSearchRequest,
  placesStatusFallback,
  precisionFromMarker,
  readMarker,
  streetApproxFallback,
  type HouseViewPrecision,
} from "../_shared/houseView.ts";

function imageResponse(bytes: Uint8Array, contentType: string, precision: HouseViewPrecision): Response {
  return new Response(bytes, {
    headers: {
      ...corsHeaders,
      "Content-Type": contentType,
      "Cache-Control": "private, max-age=86400",
      [HOUSE_VIEW_PRECISION_HEADER]: precision,
      "Access-Control-Expose-Headers": HOUSE_VIEW_PRECISION_HEADER,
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

/**
 * Outdoor panorama near an imprecise point. 50m first, then 100m when that answer is a real miss.
 * A transport failure returns null so the miss is not cached. Precise addresses stay at 50m.
 */
async function outdoorMetadataForChoice(
  lat: number,
  lng: number,
  key: string,
  expand: boolean,
): Promise<{ fetched: MetadataFetch; radius: number } | null> {
  const first = await outdoorMetadata(lat, lng, key, STREET_VIEW_RADIUS_M);
  if (!first) return null;
  if (!expand) return { fetched: first, radius: STREET_VIEW_RADIUS_M };
  const wider = nextOutdoorRadius(first.meta, STREET_VIEW_RADIUS_M);
  if (wider == null) return { fetched: first, radius: STREET_VIEW_RADIUS_M };
  const second = await outdoorMetadata(lat, lng, key, wider);
  if (!second) return null;
  return { fetched: second, radius: wider };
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
  if (cached && cached.bytes.byteLength > 0) {
    const markerFile = await download(markerPath(hash));
    const stored = markerFile ? readMarker(new TextDecoder().decode(markerFile.bytes)) : null;
    return imageResponse(cached.bytes, mediaType(cached.type), precisionFromMarker(stored));
  }

  const markerFile = await download(markerPath(hash));
  if (markerFile && readMarker(new TextDecoder().decode(markerFile.bytes)) === "none") {
    throw new HttpError(404, "No picture for that address");
  }

  const key = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) return json({ error: "not_configured" }, 501);

  await chargeMiss(user.id);

  const geocoded = await geocodeHouse(address, key);
  if (geocoded.ok && !pickHousePoint(geocoded.body)) console.error(geocodePointFallback(geocoded.body, key));

  let placesBody: unknown | null = null;
  let placesOk = true;
  if (!pickHousePoint(geocoded.body)) {
    const placed = await placesHouse(address, key);
    placesOk = placed.ok;
    if (placed.ok) {
      placesBody = placed.body;
      if (!placesDecision(address, placed.body).point) console.error(placesPointFallback(address, placed.body, key));
    }
  }

  const choice = chooseHousePoint(address, geocoded.body, placesBody);
  let pictureUrl: string;
  let metaStatus: string | undefined;
  let precision: HouseViewPrecision = "exact";
  if (choice.source !== "none") {
    const near = await outdoorMetadataForChoice(choice.point.lat, choice.point.lng, key, !choice.aim);
    if (!near) throw new HttpError(502, "Could not load the picture");
    const aimed = housePicture(choice, near.fetched.meta, key, address);
    if (!aimed) {
      console.error(
        googleStatusFallback("metadata", near.fetched.httpStatus, near.fetched.body, key)
          ?? houseViewFallback(`metadata status=${near.fetched.meta.status ?? "missing"}`, key),
      );
      throw new HttpError(502, "Could not load the picture");
    }
    if (aimed.metadataStatus === "OK" && !choice.aim) {
      console.error(streetApproxFallback(choice.point.locationType, near.radius, key));
    } else if (aimed.metadataStatus !== "OK" && choice.aim) {
      console.error(
        googleStatusFallback("satellite", near.fetched.httpStatus, near.fetched.body, key)
          ?? houseViewFallback(
            `satellite no panorama HTTP ${near.fetched.httpStatus} status=${near.fetched.meta.status ?? "missing"} error_message=`,
            key,
          ),
      );
    } else if (aimed.metadataStatus !== "OK") {
      console.error(coarseSatelliteFallback(choice.point.locationType, key));
    }
    pictureUrl = aimed.url;
    metaStatus = aimed.metadataStatus;
    precision = aimed.precision;
  } else if (!geocodeDefinitive(geocoded.httpStatus, geocoded.body) || !placesOk) {
    throw new HttpError(502, "Could not load the picture");
  } else {
    console.error(houseViewFallback("no point", key));
    await upload(markerPath(hash), new TextEncoder().encode(MARKER_NONE), "text/plain");
    throw new HttpError(404, "No picture for that address");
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
    let markerText: string | null = null;
    if (precision === "approximate") markerText = MARKER_APPROXIMATE;
    else if (outcome.marker === "satellite") markerText = MARKER_SATELLITE;
    if (markerText) {
      await upload(markerPath(hash), new TextEncoder().encode(markerText), "text/plain");
    } else {
      const removed = await admin().storage.from(HOUSE_VIEW_BUCKET).remove([markerPath(hash)]);
      if (removed.error && !(await missingObject(removed.error))) console.error(removed.error);
    }
  } catch (e) {
    console.error(e instanceof HttpError ? e.message : "house-view store failed");
  }
  return imageResponse(bytes, type, precision);
});
