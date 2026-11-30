// Signed-in only. Each address is fetched from Google at most once and kept in the private house-views bucket.
// Needs GOOGLE_MAPS_API_KEY (Street View Static API + Maps Static API) and migration 0061_house_view_cache.sql.
// Deploy with JWT checking ON. The key stays on the server. Storage and the miss table use the service role.
import { admin, corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import {
  HOUSE_VIEW_BUCKET,
  HOUSE_VIEW_MISS_WINDOW_SECONDS,
  MARKER_NONE,
  MARKER_SATELLITE,
  addressKey,
  googleOutcome,
  imagePath,
  markerPath,
  metadataUrl,
  missAllowed,
  normalizeAddress,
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

function missingObject(error: { message?: string }): boolean {
  return /object not found/i.test(error.message ?? "");
}

async function download(path: string): Promise<{ bytes: Uint8Array; type: string } | null> {
  const { data, error } = await admin().storage.from(HOUSE_VIEW_BUCKET).download(path);
  if (error) {
    if (missingObject(error)) return null;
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

  let metaStatus: string | undefined;
  try {
    const metaRes = await fetch(metadataUrl(address, key), { cache: "no-store" });
    if (!metaRes.ok) {
      await metaRes.body?.cancel();
      metaStatus = "UNKNOWN_ERROR";
    } else {
      const meta = await metaRes.json().catch(() => ({}));
      metaStatus = typeof meta.status === "string" ? meta.status : undefined;
    }
  } catch {
    console.error("house-view metadata fetch failed");
    throw new HttpError(502, "Could not load the picture");
  }

  const picture = pictureRequest(address, metaStatus, key);
  let img: Response;
  try {
    img = await fetch(picture.url, { cache: "no-store" });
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
      if (removed.error && !missingObject(removed.error)) console.error(removed.error);
    }
  } catch (e) {
    console.error(e instanceof HttpError ? e.message : "house-view store failed");
  }
  return imageResponse(bytes, type);
});
