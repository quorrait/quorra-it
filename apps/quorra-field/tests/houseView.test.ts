import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HOUSE_VIEW_CACHE_VERSION,
  HOUSE_VIEW_MISS_LIMIT,
  INTERPOLATED_SATELLITE_ZOOM,
  MARKER_NONE,
  MARKER_SATELLITE,
  ROOFTOP_SATELLITE_ZOOM,
  STREET_VIEW_FOV,
  STREET_VIEW_PITCH,
  STREET_VIEW_RADIUS_M,
  addressKey,
  aimedStreetViewUrl,
  aimedView,
  bearingDegrees,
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
  rooftopSatelliteUrl,
} from "../supabase/functions/_shared/houseView.ts";

/** sha256("v3|123 main st"). v2 cached the street-level fallback. v1 was the address alone. */
const KEY = "92101f806c56aaed8c2b185c63bf10f482cd854c57764266b1d254eade4d23d3";
const V2_KEY = "4de93d9595bf9e4febaa2388e7a6f8eeb1a2966e68b3fa89669ccc0ad2e2d1fd";
const LEGACY_KEY = "c56a092e33fef672c4d8658e31ad4b17e8ceac569d5a88ca481846966d364fe5";

test("addresses that differ only by case or spacing share one cache key", async () => {
  assert.equal(normalizeAddress("  123  Main   ST "), "123 main st");
  assert.equal(normalizeAddress("\n\t123\tmain\tst\n"), "123 main st");
  const hash = await addressKey(normalizeAddress("  123  Main   ST "));
  assert.equal(HOUSE_VIEW_CACHE_VERSION, "v3");
  assert.equal(hash, KEY);
  assert.notEqual(hash, V2_KEY);
  assert.notEqual(hash, LEGACY_KEY);
  assert.equal(await addressKey("123 main st"), hash);
  assert.equal(imagePath(hash), `${hash}.jpg`);
  assert.equal(markerPath(hash), `${hash}.marker`);
  assert.notEqual(await addressKey("123 main st."), hash);
});

test("a normalized address is capped at 200 characters", () => {
  assert.equal(normalizeAddress(`  ${"A".repeat(250)}  `).length, 200);
  assert.equal(normalizeAddress("\n\t10   Oak\tAve\n"), "10 oak ave");
});

test("without a rooftop, the address photo is unchanged", () => {
  const loc = encodeURIComponent("123 main st");
  const street = pictureRequest("123 main st", "OK", "test-key");
  assert.equal(street.marker, null);
  assert.equal(street.url, `https://maps.googleapis.com/maps/api/streetview?size=640x360&location=${loc}&fov=80&source=outdoor&key=test-key`);
  assert.equal(
    metadataUrl("123 main st", "test-key"),
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}&source=outdoor&key=test-key`,
  );

  const satellite = pictureRequest("123 main st", "ZERO_RESULTS", "test-key");
  assert.equal(satellite.marker, "satellite");
  assert.equal(satellite.url, `https://maps.googleapis.com/maps/api/staticmap?center=${loc}&zoom=19&size=640x360&maptype=satellite&key=test-key`);
  assert.equal(pictureRequest("123 main st", undefined, "test-key").marker, "satellite");
});

test("a failed picture is remembered only when Google will not succeed later", () => {
  assert.deepEqual(googleOutcome("OK", true, 200), { action: "image", marker: null });
  assert.deepEqual(googleOutcome("ZERO_RESULTS", true, 200), { action: "image", marker: "satellite" });
  assert.deepEqual(googleOutcome("ZERO_RESULTS", false, 404), { action: "none" });
  assert.deepEqual(googleOutcome("OK", false, 404), { action: "none" });
  assert.deepEqual(googleOutcome("REQUEST_DENIED", false, 403), { action: "fail" });
  assert.deepEqual(googleOutcome("OVER_QUERY_LIMIT", false, 429), { action: "fail" });
  assert.deepEqual(googleOutcome("UNKNOWN_ERROR", false, 503), { action: "fail" });
  assert.deepEqual(googleOutcome("OK", false, 500), { action: "fail" });
  assert.equal(readMarker(MARKER_NONE), "none");
  assert.equal(readMarker(`  ${MARKER_SATELLITE}\n`), "satellite");
  assert.equal(readMarker("street"), null);
});

test("a user can miss the cache 60 times an hour", () => {
  assert.equal(HOUSE_VIEW_MISS_LIMIT, 60);
  assert.equal(missAllowed(0), true);
  assert.equal(missAllowed(59), true);
  assert.equal(missAllowed(60), false);
});

test("bearing is the compass direction from the camera to the house", () => {
  assert.equal(bearingDegrees(0, 0, 1, 0), 0);
  assert.equal(bearingDegrees(0, 0, 0, 1), 90);
  assert.equal(bearingDegrees(0, 0, -1, 0), 180);
  assert.equal(bearingDegrees(0, 0, 0, -1), 270);
  assert.equal(bearingDegrees(38.89, -121.29, 38.89, -121.29), 0);
  const northeast = bearingDegrees(0, 0, 1, 1);
  assert.ok(northeast > 44 && northeast < 46, `expected about 45, got ${northeast}`);

  const forward = bearingDegrees(38.88, -121.31, 38.885, -121.302);
  const back = bearingDegrees(38.885, -121.302, 38.88, -121.31);
  const turn = ((forward - back) % 360 + 360) % 360;
  assert.ok(Math.abs(turn - 180) <= 1, `${forward} vs ${back}`);

  assert.equal(bearingDegrees(38.8907, -121.2934, 38.8912, -121.2934), 0);
  assert.equal(bearingDegrees(38.8912, -121.2929, 38.8912, -121.2934), 270);
});

test("the street photo is requested by panorama id, aimed at the house", () => {
  assert.equal(STREET_VIEW_FOV, 65);
  assert.ok(STREET_VIEW_FOV >= 60 && STREET_VIEW_FOV <= 70);
  assert.equal(STREET_VIEW_PITCH, 5);
  assert.ok(STREET_VIEW_PITCH >= 0 && STREET_VIEW_PITCH <= 5);
  assert.equal(STREET_VIEW_RADIUS_M, 50);

  const house = { lat: 38.8912, lng: -121.2934, locationType: "ROOFTOP" as const };
  const pano = { id: "abc_123-XYZ", lat: 38.8907, lng: -121.2934 };
  const view = aimedView(house, { status: "OK", pano, noPano: false }, "test-key");
  assert.deepEqual(view, {
    metadataStatus: "OK",
    url: "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=abc_123-XYZ&heading=0&fov=65&pitch=5&key=test-key",
  });
  assert.equal(
    aimedStreetViewUrl("pano/id+1", 359.6, "test-key"),
    "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=pano%2Fid%2B1&heading=0&fov=65&pitch=5&key=test-key",
  );
  assert.equal(
    aimedStreetViewUrl("pano", 360, "test-key"),
    "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=pano&heading=0&fov=65&pitch=5&key=test-key",
  );

  const where = formatLatLng(house.lat, house.lng);
  assert.equal(where, "38.8912,-121.2934");
  assert.equal(formatLatLng(38.5, -121), "38.5,-121");
  assert.equal(
    metadataUrl(where, "test-key", STREET_VIEW_RADIUS_M),
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=${encodeURIComponent(where)}&radius=50&source=outdoor&key=test-key`,
  );
  assert.equal(
    geocodeUrl("92 sierra view ct, lincoln, ca 95648", "test-key"),
    "https://maps.googleapis.com/maps/api/geocode/json?address=92%20sierra%20view%20ct%2C%20lincoln%2C%20ca%2095648&key=test-key",
  );
});

test("no outdoor panorama within 50m uses a satellite centered on the house", () => {
  assert.equal(ROOFTOP_SATELLITE_ZOOM, 20);
  assert.equal(INTERPOLATED_SATELLITE_ZOOM, 19);
  const rooftop = { lat: 38.8912, lng: -121.2934, locationType: "ROOFTOP" as const };
  const missed = aimedView(rooftop, { status: "ZERO_RESULTS", pano: null, noPano: true }, "test-key");
  assert.equal(missed?.metadataStatus, "ZERO_RESULTS");
  assert.equal(
    missed?.url,
    "https://maps.googleapis.com/maps/api/staticmap?center=38.8912%2C-121.2934&zoom=20&size=640x360&scale=2&maptype=satellite&markers=color%3Ared%7C38.8912%2C-121.2934&key=test-key",
  );
  assert.equal(rooftopSatelliteUrl(rooftop.lat, rooftop.lng, 20, "test-key"), missed?.url);

  const interpolated = aimedView(
    { ...rooftop, locationType: "RANGE_INTERPOLATED" },
    { status: "NOT_FOUND", pano: null, noPano: true },
    "test-key",
  );
  assert.equal(interpolated?.metadataStatus, "NOT_FOUND");
  assert.match(interpolated?.url ?? "", /[?&]zoom=19&/);
  assert.match(interpolated?.url ?? "", /[?&]scale=2&/);
  assert.match(interpolated?.url ?? "", /[?&]markers=/);

  const unusable = parseStreetViewMetadata({ status: "OK", location: { lat: 1, lng: 2 } });
  assert.equal(unusable.noPano, true);
  assert.equal(aimedView(rooftop, unusable, "test-key")?.metadataStatus, "ZERO_RESULTS");
  assert.equal(aimedView(rooftop, { status: "REQUEST_DENIED", pano: null, noPano: false }, "test-key"), null);
  assert.equal(aimedView(rooftop, parseStreetViewMetadata({ status: "OVER_QUERY_LIMIT" }), "test-key"), null);
  assert.equal(aimedView(rooftop, parseStreetViewMetadata(null), "test-key"), null);
});

test("geocoding prefers an exact rooftop, then an interpolated point", () => {
  assert.deepEqual(pickHousePoint({
    status: "OK",
    results: [
      { geometry: { location_type: "RANGE_INTERPOLATED", location: { lat: 1, lng: 2 } } },
      { partial_match: true, geometry: { location_type: "ROOFTOP", location: { lat: 9, lng: 9 } } },
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 3, lng: 4 } } },
      { geometry: { location_type: "ROOFTOP", location: { lat: 38.1, lng: -121.2 } } },
      { geometry: { location_type: "ROOFTOP", location: { lat: 5, lng: 6 } } },
    ],
  }), { lat: 38.1, lng: -121.2, locationType: "ROOFTOP" });

  assert.deepEqual(pickHousePoint({
    status: "OK",
    results: [
      { geometry: { location_type: "APPROXIMATE", location: { lat: 1, lng: 1 } } },
      { geometry: { location_type: "RANGE_INTERPOLATED", location: { lat: 2.5, lng: -3.5 } } },
    ],
  }), { lat: 2.5, lng: -3.5, locationType: "RANGE_INTERPOLATED" });

  assert.equal(pickHousePoint(null), null);
  assert.equal(pickHousePoint({ status: "REQUEST_DENIED", results: [], error_message: "This API is not activated" }), null);
  assert.equal(pickHousePoint({ status: "ZERO_RESULTS", results: [] }), null);
  assert.equal(pickHousePoint({ status: "OK", results: [] }), null);
  assert.equal(pickHousePoint({
    status: "OK",
    results: [{ partial_match: true, geometry: { location_type: "ROOFTOP", location: { lat: 1, lng: 2 } } }],
  }), null);
  assert.equal(pickHousePoint({
    status: "OK",
    results: [{ geometry: { location_type: "ROOFTOP", location: { lat: 91, lng: 0 } } }],
  }), null);
  assert.equal(pickHousePoint({ status: "OK", results: [{ geometry: { location_type: "ROOFTOP" } }] }), null);
  assert.equal(pickHousePoint({ status: "OK", results: [null, "nope"] }), null);
});

test("a fallback line names the Google status and leaves out the key and the url", () => {
  const key = "AIzaSyD-secret-key-value";
  const denied = googleStatusFallback("geocode", 200, {
    status: "REQUEST_DENIED",
    error_message: `key ${key} is bad.\nSee https://maps.googleapis.com/maps/api/geocode/json?address=1&key=${key}`,
    results: [],
  }, key);
  assert.equal(
    denied,
    "house-view fallback: geocode HTTP 200 status=REQUEST_DENIED error_message=key [redacted] is bad. See [url]",
  );
  assert.equal(denied?.includes(key), false);
  assert.equal(denied?.includes("maps.googleapis.com"), false);
  assert.equal(denied?.includes("https://"), false);
  assert.equal(denied?.includes("\n"), false);

  assert.equal(googleStatusFallback("geocode", 200, { status: "OK", results: [] }, key), null);
  assert.equal(
    googleStatusFallback("metadata", 403, null, key),
    "house-view fallback: metadata HTTP 403 status=missing error_message=",
  );
  assert.equal(
    googleStatusFallback("satellite", 200, { status: "ZERO_RESULTS" }, key),
    "house-view fallback: satellite HTTP 200 status=ZERO_RESULTS error_message=",
  );
  assert.equal(
    googleStatusFallback("geocode", 500, { status: "OK", error_message: "nope" }, key),
    "house-view fallback: geocode HTTP 500 status=OK error_message=nope",
  );

  const missed = geocodePointFallback({
    status: "OK",
    results: [
      { geometry: { location_type: "GEOMETRIC_CENTER" } },
      { geometry: { location_type: "APPROXIMATE" } },
      { geometry: { location_type: "GEOMETRIC_CENTER" } },
      null,
      { geometry: {} },
    ],
  }, key);
  assert.equal(
    missed,
    "house-view fallback: geocode no precise point results=5 location_types=GEOMETRIC_CENTER,APPROXIMATE,invalid,missing",
  );
  assert.equal(missed.includes(key), false);
  assert.equal(geocodePointFallback({ status: "OK" }, key), "house-view fallback: geocode no precise point results=0 location_types=none");
  assert.equal(houseViewFallback("geocode fetch failed", key), "house-view fallback: geocode fetch failed");
  const leaked = houseViewFallback(`metadata fetch failed ${key} https://example.com/path?key=${key}`, key);
  assert.equal(leaked.includes(key), false);
  assert.equal(leaked.includes("https://"), false);
  assert.equal(leaked.includes("example.com"), false);
});

test("street view metadata yields a panorama only when the outdoor search hits", () => {
  assert.deepEqual(parseStreetViewMetadata({
    status: "OK",
    pano_id: " pano1 ",
    location: { lat: 38.89, lng: -121.29 },
    copyright: "© Google",
  }), { status: "OK", pano: { id: "pano1", lat: 38.89, lng: -121.29 }, noPano: false });
  assert.deepEqual(parseStreetViewMetadata({ status: "ZERO_RESULTS" }), { status: "ZERO_RESULTS", pano: null, noPano: true });
  assert.deepEqual(parseStreetViewMetadata({ status: "NOT_FOUND" }), { status: "NOT_FOUND", pano: null, noPano: true });
  assert.deepEqual(parseStreetViewMetadata({ status: "REQUEST_DENIED" }), { status: "REQUEST_DENIED", pano: null, noPano: false });
  assert.deepEqual(parseStreetViewMetadata({ status: "UNKNOWN_ERROR" }), { status: "UNKNOWN_ERROR", pano: null, noPano: false });
  assert.deepEqual(parseStreetViewMetadata(null), { status: undefined, pano: null, noPano: false });
  assert.equal(parseStreetViewMetadata({ status: "OK", pano_id: "  ", location: { lat: 1, lng: 2 } }).noPano, true);
  assert.equal(parseStreetViewMetadata({ status: "OK", pano_id: "x", location: { lat: "38", lng: 1 } }).noPano, true);
});

function storageUnknown(message: string, originalError: unknown): Error {
  return Object.assign(new Error(message), { name: "StorageUnknownError", originalError });
}

test("an empty cache is not a server error", async () => {
  const body = JSON.stringify({ statusCode: "404", error: "NoSuchKey", message: "Object not found" });
  const response = new Response(body, {
    status: 400,
    headers: { "content-type": "application/json; charset=utf-8", "content-length": String(body.length) },
  });
  assert.equal(await missingObject(storageUnknown("", response)), true);
  assert.equal(await missingObject(storageUnknown("{}", response)), true);
  assert.equal(response.bodyUsed, false);

  assert.equal(await missingObject({ message: "Object not found" }), true);
  assert.equal(await missingObject({ name: "NoSuchKey" }), true);
  assert.equal(await missingObject({ code: "NoSuchKey" }), true);
  assert.equal(await missingObject({ error: "not_found" }), true);
  assert.equal(await missingObject({ status: 404, message: "" }), true);
  assert.equal(await missingObject({ statusCode: "400" }), true);
  assert.equal(await missingObject({ statusCode: 404, message: "missing" }), true);

  const onlyInBody = new Response(body, {
    status: 422,
    headers: { "content-type": "application/json", "content-length": String(body.length) },
  });
  assert.equal(await missingObject(storageUnknown("", onlyInBody)), true);
  assert.equal(onlyInBody.bodyUsed, false);

  const xml = "<Error><Code>NoSuchKey</Code><Message>Object not found</Message></Error>";
  const xmlResponse = new Response(xml, {
    status: 422,
    headers: { "content-type": "application/xml", "content-length": String(xml.length) },
  });
  assert.equal(await missingObject({ message: "", originalError: xmlResponse }), true);
});

test("a real storage failure is still a storage failure", async () => {
  assert.equal(await missingObject(storageUnknown("", null)), false);
  assert.equal(await missingObject(storageUnknown("{}", undefined)), false);
  assert.equal(await missingObject(null), false);
  assert.equal(await missingObject({ name: "StorageApiError", message: "Internal Server Error", status: 500 }), false);
  assert.equal(await missingObject({ status: 403, code: "AccessDenied", message: "Access denied" }), false);
  assert.equal(await missingObject({ status: 401, message: "InvalidJWT" }), false);
  const network = storageUnknown("fetch failed", Object.assign(new TypeError("fetch failed"), { code: "UND_ERR_SOCKET" }));
  assert.equal(await missingObject(network), false);

  let read = false;
  const oversized = {
    status: 500,
    headers: new Headers({ "content-type": "application/json", "content-length": "9000" }),
    clone() {
      read = true;
      return new Response(JSON.stringify({ error: "NoSuchKey" }), { status: 500 });
    },
  };
  assert.equal(await missingObject({ message: "bad gateway", originalError: oversized }), false);
  assert.equal(read, false);

  const html = new Response("<html>object not found</html>", {
    status: 500,
    headers: { "content-type": "text/html", "content-length": "31" },
  });
  assert.equal(await missingObject({ message: "bad gateway", originalError: html }), false);

  const locked = {
    status: 422,
    bodyUsed: true,
    headers: new Headers({ "content-type": "application/json", "content-length": "20" }),
    clone() {
      return new Response(JSON.stringify({ error: "NoSuchKey" }), { status: 422 });
    },
  };
  assert.equal(await missingObject({ originalError: locked }), false);

  const broken = {
    status: 422,
    headers: new Headers({ "content-type": "application/json", "content-length": "20" }),
    clone() {
      throw new Error("body locked");
    },
  };
  assert.equal(await missingObject({ message: "nope", originalError: broken }), false);
});
