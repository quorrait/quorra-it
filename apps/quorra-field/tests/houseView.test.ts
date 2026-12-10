import assert from "node:assert/strict";
import { test } from "node:test";
import {
  APPROX_STREET_FOV,
  APPROX_STREET_RADIUS_M,
  GOOD_STREET_RADIUS_M,
  HOUSE_VIEW_CACHE_VERSION,
  HOUSE_VIEW_MISS_LIMIT,
  HOUSE_VIEW_PRECISION_HEADER,
  HOUSE_VIEW_VIEWPOINT_HEADER,
  INTERPOLATED_SATELLITE_ZOOM,
  MARKER_APPROXIMATE,
  MARKER_NONE,
  MARKER_SATELLITE,
  PLACES_FIELD_MASK,
  PLACES_MAX_RESULTS,
  PLACES_SEARCH_URL,
  ROOFTOP_SATELLITE_ZOOM,
  STREET_CENTERLINE_M,
  STREET_VIEW_FOV,
  STREET_VIEW_PITCH,
  STREET_VIEW_RADIUS_M,
  addressKey,
  aimedStreetViewUrl,
  aimedView,
  approximateHeading,
  bearingDegrees,
  chooseHousePoint,
  coarseSatelliteFallback,
  distanceMeters,
  formatLatLng,
  formattedAddressMatchesStreetNumber,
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
  pickCoarsePoint,
  pickHousePoint,
  precisionFromMarker,
  placesDecision,
  placesDefinitive,
  placesPointFallback,
  placesSearchRequest,
  placesStatusFallback,
  readMarker,
  roadHeadingFromBox,
  rooftopSatelliteUrl,
  satelliteMarksPoint,
  satelliteZoom,
  streetApproxFallback,
  streetNumberToken,
  streetPhoto,
  streetSideDegrees,
  streetViewUrl,
  addressHasLocality,
  businessLocality,
  curbPanoNear,
  CURB_FOV_MIN,
  CURB_HOUSE_MAX_M,
  CURB_PANO_RADIUS_M,
  chooseDestinationTarget,
  chooseGeocodeTarget,
  destinationsOk,
  destinationsSearchRequest,
  DESTINATIONS_URL,
  googlePanoNear,
  hybridMapUrl,
  isGoogleCopyright,
  MARKER_MAP,
  offsetByMeters,
  outlineCentroid,
  pointPath,
  qualifyAddress,
  streetViewFov,
  unclearStreetFallback,
} from "../supabase/functions/_shared/houseView.ts";

/** sha256("v10|123 main st"). v9 stopped at 50m from the house. */
const KEY = "301ece279fc169c11de9015d68ea7a2ca8323dbfa2a6f83d6d736c1e95a1afea";
const V9_KEY = "c31276212bb755379c47b270e509687bd2d59a414470b992d8d641cc2fc67960";
const V8_KEY = "a64305bcc3bd0c998201e48cb99394dfb8b95baafc38a059590b3b6bfb36f682";
const V7_KEY = "0d3d9be039a6431667ea4f824f768a7e5fd5c3ea57b34794a5ac9ccfdf86ecb5";
const V6_KEY = "0eb0ff6bffc733c34fa4790d0883034719a3a561bdaf5ec091f89a9ea97c29d8";
const V5_KEY = "6b0a7e72ac5bd6795c36a48e94336eeaa393a2de6b9a95065fe0c96bd2c5e726";
const V4_KEY = "6e85b71b37adcd28867af5b5d39c24bcfd174718172edb1596dddcc17198b82f";
const V3_KEY = "92101f806c56aaed8c2b185c63bf10f482cd854c57764266b1d254eade4d23d3";
const V2_KEY = "4de93d9595bf9e4febaa2388e7a6f8eeb1a2966e68b3fa89669ccc0ad2e2d1fd";
const LEGACY_KEY = "c56a092e33fef672c4d8658e31ad4b17e8ceac569d5a88ca481846966d364fe5";
const SIERRA = "92 sierra view ct, lincoln, ca 95648";

test("addresses that differ only by case or spacing share one cache key", async () => {
  assert.equal(normalizeAddress("  123  Main   ST "), "123 main st");
  assert.equal(normalizeAddress("\n\t123\tmain\tst\n"), "123 main st");
  const hash = await addressKey(normalizeAddress("  123  Main   ST "));
  assert.equal(HOUSE_VIEW_CACHE_VERSION, "v10");
  assert.equal(HOUSE_VIEW_PRECISION_HEADER, "X-House-View-Precision");
  assert.equal(HOUSE_VIEW_VIEWPOINT_HEADER, "X-House-View-Viewpoint");
  assert.equal(hash, KEY);
  assert.notEqual(hash, V9_KEY);
  assert.notEqual(hash, V8_KEY);
  assert.notEqual(hash, V7_KEY);
  assert.notEqual(hash, V6_KEY);
  assert.notEqual(hash, V5_KEY);
  assert.notEqual(hash, V4_KEY);
  assert.notEqual(hash, V3_KEY);
  assert.notEqual(hash, V2_KEY);
  assert.notEqual(hash, LEGACY_KEY);
  assert.equal(await addressKey("123 main st"), hash);
  assert.equal(imagePath(hash), `${hash}.jpg`);
  assert.equal(markerPath(hash), `${hash}.marker`);
  assert.equal(pointPath(hash), `${hash}.point`);
  assert.notEqual(await addressKey("123 main st."), hash);
});

test("a normalized address is capped at 200 characters", () => {
  assert.equal(normalizeAddress(`  ${"A".repeat(250)}  `).length, 200);
  assert.equal(normalizeAddress("\n\t10   Oak\tAve\n"), "10 oak ave");
});

test("street view metadata can still name an address when no radius is set", () => {
  const loc = encodeURIComponent("123 main st");
  assert.equal(
    metadataUrl("123 main st", "test-key"),
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}&source=outdoor&key=test-key`,
  );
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
  assert.equal(readMarker(MARKER_APPROXIMATE), "approximate");
  assert.equal(readMarker(MARKER_MAP), "map");
  assert.equal(precisionFromMarker("map"), "map");
  assert.equal(readMarker("street"), null);
  assert.equal(precisionFromMarker("satellite"), "exact");
  assert.equal(precisionFromMarker(null), "exact");
  assert.equal(precisionFromMarker("approximate"), "approximate");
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
  assert.equal(GOOD_STREET_RADIUS_M, 30);

  const house = { lat: 38.8912, lng: -121.2934, locationType: "ROOFTOP" as const };
  const pano = { id: "abc_123-XYZ", lat: 38.89102, lng: -121.2934 };
  assert.ok(distanceMeters(pano.lat, pano.lng, house.lat, house.lng) <= GOOD_STREET_RADIUS_M);
  const view = aimedView(house, { status: "OK", pano, noPano: false }, "test-key");
  assert.deepEqual(view, {
    metadataStatus: "OK",
    precision: "exact",
    url: "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=abc_123-XYZ&heading=0&fov=65&pitch=5&key=test-key",
  });
  const far = { id: "down-the-road", lat: 38.8907, lng: -121.2934 };
  assert.ok(distanceMeters(far.lat, far.lng, house.lat, house.lng) > GOOD_STREET_RADIUS_M);
  assert.equal(aimedView(house, { status: "OK", pano: far, noPano: false }, "test-key"), null);
  assert.equal(
    aimedStreetViewUrl("pano/id+1", 359.6, "test-key"),
    "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=pano%2Fid%2B1&heading=0&fov=65&pitch=5&key=test-key",
  );
  assert.equal(
    aimedStreetViewUrl("pano", 360, "test-key"),
    "https://maps.googleapis.com/maps/api/streetview?size=640x360&pano=pano&heading=0&fov=65&pitch=5&key=test-key",
  );

  const closePano = { id: "near-door", lat: 38.89118, lng: -121.2934 };
  const closeView = aimedView(house, { status: "OK", pano: closePano, noPano: false }, "test-key");
  assert.equal(closeView?.precision, "exact");
  assert.equal(closeView?.url, aimedStreetViewUrl("near-door", bearingDegrees(closePano.lat, closePano.lng, house.lat, house.lng), "test-key"));
  assert.match(closeView?.url ?? "", /fov=65/);
  assert.equal(closeView?.url.includes("fov=75"), false);

  const where = formatLatLng(house.lat, house.lng);
  assert.equal(where, "38.8912,-121.2934");
  assert.equal(formatLatLng(38.5, -121), "38.5,-121");
  assert.equal(
    metadataUrl(where, "test-key", STREET_VIEW_RADIUS_M),
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=${encodeURIComponent(where)}&radius=50&source=outdoor&key=test-key`,
  );
  assert.equal(
    geocodeUrl("92 sierra view ct, lincoln, ca 95648", "test-key"),
    "https://maps.googleapis.com/maps/api/geocode/json?address=92%20sierra%20view%20ct%2C%20lincoln%2C%20ca%2095648&components=country:US&region=us&key=test-key",
  );
});

test("no outdoor panorama within 30m is not a photo", () => {
  assert.equal(ROOFTOP_SATELLITE_ZOOM, 20);
  assert.equal(INTERPOLATED_SATELLITE_ZOOM, 19);
  const rooftop = { lat: 38.8912, lng: -121.2934, locationType: "ROOFTOP" as const };
  assert.equal(aimedView(rooftop, { status: "ZERO_RESULTS", pano: null, noPano: true }, "test-key"), null);
  assert.equal(
    rooftopSatelliteUrl(rooftop.lat, rooftop.lng, 20, "test-key"),
    "https://maps.googleapis.com/maps/api/staticmap?center=38.8912%2C-121.2934&zoom=20&size=640x360&scale=2&maptype=satellite&markers=color%3Ared%7C38.8912%2C-121.2934&key=test-key",
  );
  assert.equal(rooftopSatelliteUrl(rooftop.lat, rooftop.lng, 20, "test-key").includes("markers="), true);

  const interpolated = aimedView(
    { ...rooftop, locationType: "RANGE_INTERPOLATED" },
    { status: "NOT_FOUND", pano: null, noPano: true },
    "test-key",
  );
  assert.equal(interpolated, null);
  assert.equal(satelliteMarksPoint("ROOFTOP"), true);
  assert.equal(satelliteMarksPoint("RANGE_INTERPOLATED"), true);
  assert.equal(satelliteMarksPoint("PLACE"), true);
  assert.equal(satelliteMarksPoint("GEOMETRIC_CENTER"), false);
  assert.equal(satelliteMarksPoint("APPROXIMATE"), false);

  const unusable = parseStreetViewMetadata({ status: "OK", location: { lat: 1, lng: 2 } });
  assert.equal(unusable.noPano, true);
  assert.equal(aimedView(rooftop, unusable, "test-key"), null);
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

function sierraGeocode() {
  return {
    status: "OK",
    results: [
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 38.891, lng: -121.293 } } },
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 38.88, lng: -121.28 } } },
    ],
  };
}

function sierraPlace(overrides: { formattedAddress?: string; types?: string[]; latitude?: number; longitude?: number } = {}) {
  return {
    places: [{
      formattedAddress: overrides.formattedAddress ?? "92 Sierra View Ct, Lincoln, CA 95648, USA",
      types: overrides.types ?? ["street_address"],
      location: { latitude: overrides.latitude ?? 38.8915, longitude: overrides.longitude ?? -121.2935 },
    }],
  };
}

test("the street number is the first house number, not a longer number or the zip", () => {
  assert.equal(streetNumberToken(SIERRA), "92");
  assert.equal(streetNumberToken("123 4th st, springfield"), "123");
  assert.equal(streetNumberToken("92a main st"), "92a");
  assert.equal(streetNumberToken("92-94 oak ave"), "92-94");
  assert.equal(streetNumberToken("4th st"), null);
  assert.equal(streetNumberToken("lincoln, ca"), null);

  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "92 Sierra View Ct, Lincoln, CA 95648, USA"), true);
  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "92 Sierra View Court, Lincoln, CA 95648, USA"), true);
  assert.equal(
    formattedAddressMatchesStreetNumber("92 sierra view ct apt 2, lincoln, ca 95648", "92 Sierra View Ct, Lincoln, CA 95648, USA"),
    true,
  );
  assert.equal(formattedAddressMatchesStreetNumber("92a main st", "92A Main St, Town, CA 90000"), true);
  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "192 Sierra View Ct, Lincoln, CA 95648, USA"), false);
  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "90 Sierra View Ct, Lincoln, CA 95648, USA"), false);
  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "92A Sierra View Ct, Lincoln, CA 95648, USA"), false);
  assert.equal(formattedAddressMatchesStreetNumber(SIERRA, "Sierra View Ct, Lincoln, CA 95648, USA"), false);
  assert.equal(formattedAddressMatchesStreetNumber("lincoln, ca", "Lincoln, CA, USA"), false);
});

test("places text search posts the address and keeps the key out of the url", () => {
  const request = placesSearchRequest(SIERRA, "test-key");
  assert.equal(request.url, PLACES_SEARCH_URL);
  assert.equal(request.url, "https://places.googleapis.com/v1/places:searchText");
  assert.equal(request.url.includes("test-key"), false);
  assert.equal(request.url.includes("key="), false);
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.equal(request.headers["X-Goog-Api-Key"], "test-key");
  assert.equal(request.headers["X-Goog-FieldMask"], PLACES_FIELD_MASK);
  assert.equal(request.headers["X-Goog-FieldMask"], "places.location,places.formattedAddress,places.types");
  assert.equal(PLACES_MAX_RESULTS, 5);
  assert.deepEqual(request.body, { textQuery: SIERRA, maxResultCount: 5, regionCode: "US" });
});

test("places accepts a street address or premise with the same street number", () => {
  const accepted = placesDecision(SIERRA, sierraPlace());
  assert.equal(accepted.detail, "");
  assert.deepEqual(accepted.point, { lat: 38.8915, lng: -121.2935, locationType: "PLACE" });
  assert.equal(placesDecision(SIERRA, sierraPlace({ types: ["premise", "geocode"] })).point?.locationType, "PLACE");
  assert.equal(placesDecision(SIERRA, sierraPlace({ types: ["subpremise"] })).point, null);
  assert.equal(placesDecision(SIERRA, sierraPlace({ types: ["subpremise"] })).detail, "rejected types=subpremise");
  assert.equal(placesDecision(SIERRA, sierraPlace({ types: ["Street_Address"] })).point?.locationType, "PLACE");

  assert.deepEqual(placesDecision(SIERRA, sierraPlace({ types: ["route", "geocode"] })), {
    point: null,
    detail: "rejected types=route,geocode",
  });
  assert.deepEqual(
    placesDecision(SIERRA, sierraPlace({ formattedAddress: "90 Sierra View Ct, Lincoln, CA 95648, USA" })),
    { point: null, detail: "rejected types=street_address number=mismatch" },
  );
  assert.deepEqual(
    placesDecision(SIERRA, sierraPlace({ formattedAddress: "Sierra View Ct, Lincoln, CA 95648, USA" })),
    { point: null, detail: "rejected types=street_address number=mismatch" },
  );
  assert.deepEqual(
    placesDecision(SIERRA, sierraPlace({ formattedAddress: "" })),
    { point: null, detail: "rejected types=street_address number=missing" },
  );
  assert.deepEqual(placesDecision("lincoln, ca", sierraPlace()), {
    point: null,
    detail: "rejected types=street_address number=missing",
  });
  assert.deepEqual(placesDecision(SIERRA, {
    places: [{
      types: ["premise"],
      formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
      location: { lat: 1, lng: 2 },
    }],
  }), { point: null, detail: "rejected types=premise number=ok location=missing" });
  assert.equal(
    placesDecision(SIERRA, sierraPlace({ latitude: 91, longitude: 0 })).detail,
    "rejected types=street_address number=ok location=missing",
  );
  assert.deepEqual(placesDecision(SIERRA, {
    places: [
      {
        types: ["street_address"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 91, longitude: 0 },
      },
      {
        types: ["premise"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 4, longitude: 5 },
      },
    ],
  }).point, { lat: 4, lng: 5, locationType: "PLACE" });
  assert.deepEqual(placesDecision(SIERRA, {
    places: [{
      types: ["street_address"],
      formatted_address: "92 Sierra View Ct, Lincoln, CA 95648, USA",
      location: { latitude: 1, longitude: 2 },
    }],
  }), { point: null, detail: "rejected types=street_address number=missing" });
  assert.deepEqual(placesDecision(SIERRA, { places: [] }), { point: null, detail: "no result" });
  assert.deepEqual(placesDecision(SIERRA, {}), { point: null, detail: "no result" });
  assert.deepEqual(placesDecision(SIERRA, null), { point: null, detail: "no result" });
  assert.deepEqual(placesDecision(SIERRA, {
    places: [
      {
        types: ["route"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 1, longitude: 2 },
      },
      {
        types: ["street_address"],
        formattedAddress: "90 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 3, longitude: 4 },
      },
      {
        types: ["premise"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 9, longitude: 8 },
      },
      {
        types: ["subpremise"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 7, longitude: 7 },
      },
    ],
  }), { point: { lat: 9, lng: 8, locationType: "PLACE" }, detail: "" });
  assert.deepEqual(placesDecision(SIERRA, {
    places: [
      {
        types: ["street_address"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 5, longitude: 6 },
      },
      {
        types: ["premise"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 9, longitude: 8 },
      },
    ],
  }).point, { lat: 5, lng: 6, locationType: "PLACE" });
  assert.deepEqual(placesDecision(SIERRA, {
    places: [
      null,
      {
        types: ["route"],
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        location: { latitude: 1, longitude: 2 },
      },
      {
        types: ["locality"],
        formattedAddress: "Lincoln, CA, USA",
        location: { latitude: 3, longitude: 4 },
      },
    ],
  }), { point: null, detail: "rejected types=route" });
  assert.equal(
    placesDecision(SIERRA, { places: [{ formattedAddress: "92 Sierra View Ct", location: { latitude: 1, longitude: 2 } }] }).detail,
    "rejected types=missing",
  );
});

/** Same meters-per-degree the road axis uses, so a test box has the span the function measures. */
const METERS_PER_DEGREE = 111_320;

function boxAround(lat: number, lng: number, northM: number, eastM: number) {
  const dLat = northM / METERS_PER_DEGREE;
  const dLng = eastM / (METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180));
  return {
    northeast: { lat: lat + dLat / 2, lng: lng + dLng / 2 },
    southwest: { lat: lat - dLat / 2, lng: lng - dLng / 2 },
  };
}

test("an approximate photo looks across the street at the houses", () => {
  assert.equal(APPROX_STREET_FOV, 75);
  assert.ok(APPROX_STREET_FOV >= 70 && APPROX_STREET_FOV <= 80);
  assert.equal(APPROX_STREET_RADIUS_M, 100);
  assert.equal(STREET_CENTERLINE_M, 10);
  assert.equal(STREET_VIEW_FOV, 65);

  const point = { lat: 38.891, lng: -121.293 };
  const pano = { lat: 38.89103, lng: -121.293 };
  const apart = distanceMeters(pano.lat, pano.lng, point.lat, point.lng);
  assert.ok(apart > 0 && apart <= STREET_CENTERLINE_M, `expected within 10m, got ${apart}`);
  assert.equal(bearingDegrees(pano.lat, pano.lng, point.lat, point.lng), 180);

  assert.equal(streetSideDegrees(null), 90);
  assert.equal(streetSideDegrees("92"), 90);
  assert.equal(streetSideDegrees("92a"), 90);
  assert.equal(streetSideDegrees("92-94"), 90);
  assert.equal(streetSideDegrees("91-100"), 90);
  assert.equal(streetSideDegrees("91"), -90);
  assert.equal(streetSideDegrees("123"), -90);
  assert.equal(streetSideDegrees("91-93"), -90);
  assert.equal(streetSideDegrees("100-101"), -90);
  assert.equal(streetSideDegrees("4th"), 90);

  const none = { bounds: null, viewport: null };
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, none, "92"), 270);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, none, null), 270);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, none, "91"), 90);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, none, "100-101"), 90);

  const eastWest = boxAround(point.lat, point.lng, 20, 200);
  const northSouth = boxAround(point.lat, point.lng, 200, 20);
  const square = boxAround(point.lat, point.lng, 100, 100);
  assert.equal(roadHeadingFromBox(eastWest, point.lat), 90);
  assert.equal(roadHeadingFromBox(northSouth, point.lat), 0);
  assert.equal(roadHeadingFromBox(square, point.lat), null);
  assert.equal(roadHeadingFromBox(boxAround(point.lat, point.lng, 100, 110), point.lat), null);
  assert.equal(roadHeadingFromBox(boxAround(point.lat, point.lng, 100, 130), point.lat), 90);
  assert.equal(roadHeadingFromBox(null, point.lat), null);
  assert.equal(roadHeadingFromBox(boxAround(point.lat, point.lng, 0.2, 0.2), point.lat), null);

  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: eastWest, viewport: northSouth }, "92"), 180);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: eastWest, viewport: null }, "91"), 0);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: null, viewport: northSouth }, "100"), 90);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: null, viewport: northSouth }, "101"), 270);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: square, viewport: null }, "92"), 270);
  assert.equal(approximateHeading(pano.lat, pano.lng, point.lat, point.lng, { bounds: square, viewport: eastWest }, "92"), 180);

  const coarseChoice = {
    source: "coarse" as const,
    aim: false as const,
    point: { lat: point.lat, lng: point.lng, locationType: "GEOMETRIC_CENTER" as const },
    bounds: eastWest,
    viewport: null,
  };
  assert.equal(housePicture(coarseChoice, { status: "OK", pano: { id: "curb", lat: pano.lat, lng: pano.lng }, noPano: false }, "test-key", "92 sierra view ct"), null);
  assert.equal(streetPhoto(coarseChoice, { status: "OK", pano: { id: "curb", lat: pano.lat, lng: pano.lng }, noPano: false }, "test-key").action, "none");

  const far = { lat: 38.891, lng: -121.2935 };
  const farApart = distanceMeters(far.lat, far.lng, point.lat, point.lng);
  assert.ok(farApart > STREET_CENTERLINE_M, `expected beyond 10m, got ${farApart}`);
  const toward = bearingDegrees(far.lat, far.lng, point.lat, point.lng);
  assert.equal(approximateHeading(far.lat, far.lng, point.lat, point.lng, { bounds: eastWest, viewport: northSouth }, "92"), toward);
  assert.equal(approximateHeading(far.lat, far.lng, point.lat, point.lng, none, "91"), toward);
  assert.equal(approximateHeading(point.lat, point.lng, point.lat, point.lng, none, "92"), 90);

  assert.equal(nextOutdoorRadius({ status: "ZERO_RESULTS", pano: null, noPano: true }, STREET_VIEW_RADIUS_M), APPROX_STREET_RADIUS_M);
  assert.equal(nextOutdoorRadius({ status: "NOT_FOUND", pano: null, noPano: true }, 50), 100);
  assert.equal(nextOutdoorRadius({ status: "OK", pano: null, noPano: true }, 50), 100);
  assert.equal(nextOutdoorRadius({ status: "ZERO_RESULTS", pano: null, noPano: true }, 100), null);
  assert.equal(nextOutdoorRadius({ status: "OK", pano: { id: "p", lat: 1, lng: 2 }, noPano: false }, 50), null);
  assert.equal(nextOutdoorRadius({ status: "REQUEST_DENIED", pano: null, noPano: false }, 50), null);
  assert.equal(
    metadataUrl("38.891,-121.293", "test-key", APPROX_STREET_RADIUS_M),
    `https://maps.googleapis.com/maps/api/streetview/metadata?location=${encodeURIComponent("38.891,-121.293")}&radius=100&source=outdoor&key=test-key`,
  );
});

test("a coarse geocode is not used as the house photo", () => {
  assert.deepEqual(chooseHousePoint(SIERRA, {
    status: "OK",
    results: [
      {
        geometry: {
          location_type: "APPROXIMATE",
          location: { lat: 1, lng: 1 },
          viewport: { northeast: { lat: 2, lng: 2 }, southwest: { lat: 0, lng: 0 } },
        },
      },
      {
        geometry: {
          location_type: "GEOMETRIC_CENTER",
          location: { lat: 38.891, lng: -121.293 },
          bounds: { northeast: { lat: 38.892, lng: -121.29 }, southwest: { lat: 38.89, lng: -121.296 } },
          viewport: { northeast: { lat: 38.893, lng: -121.289 }, southwest: { lat: 38.889, lng: -121.297 } },
        },
      },
      {
        geometry: {
          location_type: "GEOMETRIC_CENTER",
          location: { lat: 9, lng: 9 },
          bounds: { northeast: { lat: 10, lng: 10 }, southwest: { lat: 8, lng: 8 } },
        },
      },
    ],
  }, { places: [] }), { source: "none", point: null, aim: false });

  assert.deepEqual(pickCoarsePoint({
    status: "OK",
    results: [{
      geometry: {
        location_type: "GEOMETRIC_CENTER",
        location: { lat: 38.891, lng: -121.293 },
        bounds: { northeast: { lat: 38.892, lng: -121.29 }, southwest: { lat: 38.89, lng: -121.296 } },
      },
    }],
  }), { lat: 38.891, lng: -121.293, locationType: "GEOMETRIC_CENTER" });

  assert.deepEqual(chooseHousePoint("10 oak ave", {
    status: "OK",
    results: [{
      geometry: {
        location_type: "APPROXIMATE",
        location: { lat: 3, lng: 4 },
        bounds: { northeast: { lat: 1, lng: 5 }, southwest: { lat: 2, lng: 3 } },
        viewport: { northeast: { lat: "nope", lng: 1 }, southwest: { lat: 0, lng: 0 } },
      },
    }],
  }, null), { source: "none", point: null, aim: false });
});

test("lookup uses geocoding, then places, then a street photo of the nearest houses", () => {
  const places = sierraPlace();
  const geocode = sierraGeocode();
  const fromGeocode = chooseHousePoint(SIERRA, {
    status: "OK",
    results: [
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 1, lng: 1 } } },
      { geometry: { location_type: "ROOFTOP", location: { lat: 10, lng: 20 } } },
    ],
  }, places);
  assert.deepEqual(fromGeocode, { source: "geocode", aim: true, point: { lat: 10, lng: 20, locationType: "ROOFTOP" } });

  const interpolated = chooseHousePoint(SIERRA, {
    status: "OK",
    results: [
      { geometry: { location_type: "APPROXIMATE", location: { lat: 1, lng: 1 } } },
      { geometry: { location_type: "RANGE_INTERPOLATED", location: { lat: 2.5, lng: -3.5 } } },
    ],
  }, places);
  assert.equal(interpolated.source, "places");
  assert.deepEqual(interpolated.point, { lat: 38.8915, lng: -121.2935, locationType: "PLACE" });

  const fromPlaces = chooseHousePoint(SIERRA, geocode, places);
  assert.deepEqual(fromPlaces, {
    source: "places",
    aim: true,
    point: { lat: 38.8915, lng: -121.2935, locationType: "PLACE" },
  });

  const missedPlace = chooseHousePoint(
    SIERRA,
    geocode,
    sierraPlace({ formattedAddress: "90 Sierra View Ct, Lincoln, CA 95648, USA", latitude: 1, longitude: 2 }),
  );
  assert.deepEqual(missedPlace, { source: "none", point: null, aim: false });
  assert.equal(chooseHousePoint(SIERRA, geocode, sierraPlace({ types: ["route"] })).source, "none");
  assert.equal(chooseHousePoint(SIERRA, geocode, null).source, "none");

  const pano = { id: "pano92", lat: 38.8914, lng: -121.2935 };
  assert.ok(distanceMeters(pano.lat, pano.lng, 38.8915, -121.2935) <= GOOD_STREET_RADIUS_M);
  const heading = bearingDegrees(pano.lat, pano.lng, 38.8915, -121.2935);
  const aimed = housePicture(fromPlaces, { status: "OK", pano, noPano: false }, "test-key");
  assert.equal(aimed?.metadataStatus, "OK");
  assert.equal(aimed?.precision, "exact");
  assert.equal(aimed?.url, aimedStreetViewUrl("pano92", heading, "test-key"));
  assert.equal(aimed?.url.includes("location="), false);
  assert.equal(aimed?.url.includes("fov=65"), true);
  assert.equal(aimed?.url.includes("markers="), false);

  const farPano = { id: "pano-far", lat: 38.891, lng: -121.2935 };
  assert.ok(distanceMeters(farPano.lat, farPano.lng, 38.8915, -121.2935) > GOOD_STREET_RADIUS_M);
  const farPhoto = streetPhoto(fromPlaces, { status: "OK", pano: farPano, noPano: false }, "test-key");
  assert.equal(farPhoto.action, "none");
  if (farPhoto.action !== "none") return;
  assert.deepEqual(farPhoto.viewpoint, { lat: 38.8915, lng: -121.2935 });
  assert.equal(housePicture(fromPlaces, { status: "OK", pano: farPano, noPano: false }, "test-key"), null);

  const noPano = streetPhoto(fromPlaces, { status: "ZERO_RESULTS", pano: null, noPano: true }, "test-key");
  assert.equal(noPano.action, "none");
  if (noPano.action !== "none") return;
  assert.deepEqual(noPano.viewpoint, { lat: 38.8915, lng: -121.2935 });
  assert.equal(housePicture(fromPlaces, { status: "ZERO_RESULTS", pano: null, noPano: true }, "test-key"), null);
  assert.equal(streetPhoto(fromPlaces, { status: "REQUEST_DENIED", pano: null, noPano: false }, "test-key").action, "retry");
  assert.equal(housePicture(fromPlaces, null, "test-key"), null);
  assert.equal(chooseHousePoint(SIERRA, { status: "ZERO_RESULTS", results: [] }, { places: [] }).source, "none");
  assert.equal(streetPhoto({ source: "none", point: null, aim: false }, null, "test-key").action, "none");
  assert.equal(housePicture({ source: "none", point: null, aim: false }, null, "test-key"), null);
  assert.deepEqual(chooseHousePoint(SIERRA, {
    status: "OK",
    results: [
      { partial_match: true, geometry: { location_type: "ROOFTOP", location: { lat: 9, lng: 9 } } },
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 4, lng: 5 } } },
    ],
  }, null), { source: "none", point: null, aim: false });
});

test("a coarse satellite point prefers a geometric center over an approximate point", () => {
  assert.deepEqual(pickCoarsePoint({
    status: "OK",
    results: [
      { geometry: { location_type: "APPROXIMATE", location: { lat: 1, lng: 1 } } },
      { partial_match: true, geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 8, lng: 8 } } },
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 3, lng: 4 } } },
      { geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 5, lng: 6 } } },
    ],
  }), { lat: 3, lng: 4, locationType: "GEOMETRIC_CENTER" });

  assert.deepEqual(pickCoarsePoint({
    status: "OK",
    results: [
      { partial_match: true, geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 8, lng: 8 } } },
      { geometry: { location_type: "APPROXIMATE", location: { lat: 1, lng: 2 } } },
    ],
  }), { lat: 8, lng: 8, locationType: "GEOMETRIC_CENTER" });

  assert.deepEqual(pickCoarsePoint({
    status: "OK",
    results: [{ geometry: { location_type: "APPROXIMATE", location: { lat: 1.5, lng: 2.5 } } }],
  }), { lat: 1.5, lng: 2.5, locationType: "APPROXIMATE" });

  assert.equal(pickCoarsePoint({
    status: "OK",
    results: [{ partial_match: true, geometry: { location_type: "APPROXIMATE", location: { lat: 7, lng: 7 } } }],
  })?.lat, 7);
  assert.equal(pickCoarsePoint({
    status: "OK",
    results: [{ geometry: { location_type: "ROOFTOP", location: { lat: 1, lng: 2 } } }],
  }), null);
  assert.equal(pickCoarsePoint({ status: "REQUEST_DENIED", results: [] }), null);
  assert.equal(pickCoarsePoint({ status: "OK", results: [{ geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 91, lng: 0 } } }] }), null);
  assert.equal(pickCoarsePoint(null), null);
  assert.equal(satelliteZoom("GEOMETRIC_CENTER"), INTERPOLATED_SATELLITE_ZOOM);
  assert.equal(satelliteZoom("APPROXIMATE"), INTERPOLATED_SATELLITE_ZOOM);
  assert.equal(satelliteZoom("RANGE_INTERPOLATED"), INTERPOLATED_SATELLITE_ZOOM);
  assert.equal(satelliteZoom("PLACE"), ROOFTOP_SATELLITE_ZOOM);
  assert.equal(satelliteZoom("ROOFTOP"), ROOFTOP_SATELLITE_ZOOM);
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

  const deniedPlaces = placesStatusFallback(403, {
    error: {
      status: "PERMISSION_DENIED",
      message: `key ${key} is bad.\nSee https://places.googleapis.com/v1/places:searchText`,
    },
  }, key);
  assert.equal(
    deniedPlaces,
    "house-view fallback: places HTTP 403 status=PERMISSION_DENIED error_message=key [redacted] is bad. See [url]",
  );
  assert.equal(deniedPlaces?.includes(key), false);
  assert.equal(deniedPlaces?.includes("places.googleapis.com"), false);
  assert.equal(placesStatusFallback(200, { places: [] }, key), null);
  assert.equal(placesStatusFallback(200, {}, key), null);
  assert.equal(placesStatusFallback(200, null, key), "house-view fallback: places HTTP 200 status=missing error_message=");
  assert.equal(placesDefinitive(200, { places: [] }), true);
  assert.equal(placesDefinitive(200, {}), true);
  assert.equal(placesDefinitive(200, { error: { status: "PERMISSION_DENIED" } }), false);
  assert.equal(placesDefinitive(403, null), false);
  assert.equal(geocodeDefinitive(200, { status: "OK" }), true);
  assert.equal(geocodeDefinitive(200, { status: "ZERO_RESULTS" }), true);
  assert.equal(geocodeDefinitive(200, { status: "REQUEST_DENIED" }), false);
  assert.equal(geocodeDefinitive(500, { status: "OK" }), false);
  assert.equal(geocodeDefinitive(0, null), false);

  const rejected = placesPointFallback(SIERRA, {
    places: [{
      types: ["route"],
      formattedAddress: `https://evil.example/${key}`,
      location: { latitude: 1, longitude: 2 },
    }],
  }, key);
  assert.equal(rejected, "house-view fallback: places rejected types=route");
  assert.equal(rejected.includes(key), false);
  assert.equal(rejected.includes("https://"), false);
  assert.equal(placesPointFallback(SIERRA, { places: [] }, key), "house-view fallback: places no result");
  assert.equal(coarseSatelliteFallback("GEOMETRIC_CENTER", key), "house-view fallback: satellite location_type=GEOMETRIC_CENTER");
  assert.equal(streetApproxFallback("GEOMETRIC_CENTER", 50, key), "house-view fallback: street-approx location_type=GEOMETRIC_CENTER radius=50");
  assert.equal(streetApproxFallback("APPROXIMATE", 100, key), "house-view fallback: street-approx location_type=APPROXIMATE radius=100");
  assert.equal(streetApproxFallback("GEOMETRIC_CENTER", 50, key).includes(key), false);
  assert.equal(houseViewFallback("no point", key), "house-view fallback: no point");
});

test("street view metadata yields a panorama only when the outdoor search hits", () => {
  assert.deepEqual(parseStreetViewMetadata({
    status: "OK",
    pano_id: " pano1 ",
    location: { lat: 38.89, lng: -121.29 },
    copyright: "© Google",
  }), { status: "OK", pano: { id: "pano1", lat: 38.89, lng: -121.29, copyright: "© Google", date: null }, noPano: false });
  assert.deepEqual(parseStreetViewMetadata({ status: "ZERO_RESULTS" }), { status: "ZERO_RESULTS", pano: null, noPano: true });
  assert.deepEqual(parseStreetViewMetadata({ status: "NOT_FOUND" }), { status: "NOT_FOUND", pano: null, noPano: true });
  assert.deepEqual(parseStreetViewMetadata({ status: "REQUEST_DENIED" }), { status: "REQUEST_DENIED", pano: null, noPano: false });
  assert.deepEqual(parseStreetViewMetadata({ status: "UNKNOWN_ERROR" }), { status: "UNKNOWN_ERROR", pano: null, noPano: false });
  assert.deepEqual(parseStreetViewMetadata(null), { status: undefined, pano: null, noPano: false });
  assert.equal(parseStreetViewMetadata({ status: "OK", pano_id: "  ", location: { lat: 1, lng: 2 } }).noPano, true);
  assert.equal(parseStreetViewMetadata({ status: "OK", pano_id: "x", location: { lat: "38", lng: 1 } }).noPano, true);
});

test("a street with no city gets the business city and state, and Street View opens on the point", () => {
  assert.equal(addressHasLocality("3136 declaration ave"), false);
  assert.equal(addressHasLocality("3136 declaration avenue"), false);
  assert.equal(addressHasLocality("123 main st apt 4"), false);
  assert.equal(addressHasLocality("92 sierra view ct, lincoln, ca 95648"), true);
  assert.equal(addressHasLocality("92 sierra view ct, lincoln"), true);
  assert.equal(addressHasLocality("92 sierra view ct, ca"), true);
  assert.equal(addressHasLocality("92 sierra view ct, ca 95648"), true);
  assert.equal(addressHasLocality("92 sierra view ct 95648"), true);

  assert.deepEqual(businessLocality("123 Main St, Roseville, CA 95678", "CA"), { city: "Roseville", state: "CA" });
  assert.deepEqual(businessLocality("123 Main St, Roseville, CA 95678", ""), { city: "Roseville", state: "CA" });
  assert.deepEqual(businessLocality("123 Main St", "CA"), { city: null, state: "CA" });
  assert.deepEqual(businessLocality("Rocklin, CA", ""), { city: "Rocklin", state: "CA" });
  assert.deepEqual(businessLocality("Rocklin, CA 95677", "CA"), { city: "Rocklin", state: "CA" });
  assert.equal(qualifyAddress("3136 Declaration Ave", "Rocklin", "CA"), "3136 Declaration Ave, Rocklin, CA");
  assert.deepEqual(businessLocality("", "nope"), { city: null, state: null });

  assert.equal(qualifyAddress("3136 Declaration Ave", "Roseville", "CA"), "3136 Declaration Ave, Roseville, CA");
  assert.equal(qualifyAddress("3136 declaration ave", "Roseville", "CA"), "3136 declaration ave, Roseville, CA");
  assert.equal(
    qualifyAddress("92 sierra view ct, lincoln, ca 95648", "Roseville", "CA"),
    "92 sierra view ct, lincoln, ca 95648",
  );
  assert.equal(qualifyAddress("3136 Declaration Ave", null, null), "3136 Declaration Ave");
  assert.equal(qualifyAddress("3136 Declaration Ave", null, "CA"), "3136 Declaration Ave, CA");

  assert.equal(
    streetViewUrl("3136 Declaration Ave", { lat: 38.8912, lng: -121.2934 }),
    "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=38.8912,-121.2934",
  );
  assert.equal(
    streetViewUrl("3136 Declaration Ave", "38.8912,-121.2934"),
    "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=38.8912,-121.2934",
  );
  assert.equal(
    streetViewUrl("3136 Declaration Ave", null),
    "https://www.google.com/maps/search/?api=1&query=3136%20Declaration%20Ave",
  );
  assert.equal(
    unclearStreetFallback("ROOFTOP", 42, "secret-key"),
    "house-view fallback: no clear street view location_type=ROOFTOP distance_m=42",
  );
  assert.equal(unclearStreetFallback("PLACE", null).includes("distance_m=none"), true);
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

function squarePolygon(lat: number, lng: number, span = 0.0002) {
  return {
    type: "Polygon",
    coordinates: [[
      [lng - span, lat - span],
      [lng + span, lat - span],
      [lng + span, lat + span],
      [lng - span, lat + span],
      [lng - span, lat - span],
    ]],
  };
}

test("search destinations uses the entrance, then the building point, and rejects a route", () => {
  const request = destinationsSearchRequest(SIERRA, "test-key");
  assert.equal(request.url, DESTINATIONS_URL);
  assert.equal(request.url, "https://geocode.googleapis.com/v4/geocode/destinations");
  assert.equal(request.url.includes("test-key"), false);
  assert.equal(request.headers["X-Goog-Api-Key"], "test-key");
  assert.equal(request.headers["X-Goog-FieldMask"].includes("destinations.entrances.location"), true);
  assert.equal(request.headers["X-Goog-FieldMask"].includes("destinations.primary.types"), true);
  assert.deepEqual(request.body, { addressQuery: { addressQuery: SIERRA }, regionCode: "US" });
  assert.equal(destinationsOk(200, { destinations: [] }), true);
  assert.equal(destinationsOk(200, { error: { status: "INVALID_ARGUMENT" } }), false);
  assert.equal(destinationsOk(500, { destinations: [] }), false);

  const entrance = chooseDestinationTarget(SIERRA, {
    destinations: [{
      primary: {
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        structureType: "BUILDING",
        types: ["street_address", "premise"],
        location: { latitude: 38.8915, longitude: -121.2935 },
        displayPolygon: squarePolygon(38.8915, -121.2935),
      },
      entrances: [
        { location: { latitude: 38.8912, longitude: -121.2935 }, tags: ["SIDE"] },
        { location: { latitude: 38.8914, longitude: -121.2935 }, tags: ["PREFERRED"] },
      ],
      navigationPoints: [{ location: { latitude: 38.8917, longitude: -121.2935 } }],
    }],
  });
  assert.equal(entrance?.kind, "entrance");
  assert.equal(entrance?.pin, true);
  assert.equal(entrance?.lat, 38.8914);
  assert.deepEqual(entrance?.navigation, [{ lat: 38.8917, lng: -121.2935 }]);

  const located = chooseDestinationTarget(SIERRA, {
    destinations: [{
      primary: {
        formattedAddress: "92 Sierra View Court, Lincoln, CA 95648, USA",
        structureType: "BUILDING",
        types: ["premise"],
        location: { latitude: 38.8915, longitude: -121.2935 },
        displayPolygon: squarePolygon(38.9, -121.3),
      },
    }],
  });
  assert.equal(located?.kind, "rooftop");
  assert.equal(located?.lat, 38.8915);
  assert.equal(located?.lng, -121.2935);

  const onlyOutline = chooseDestinationTarget(SIERRA, {
    destinations: [{
      primary: {
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        structureType: "BUILDING",
        types: ["street_address"],
        displayPolygon: squarePolygon(38.8915, -121.2935),
      },
    }],
  });
  assert.equal(onlyOutline?.kind, "building");
  const center = outlineCentroid(squarePolygon(38.8915, -121.2935));
  assert.ok(center);
  assert.ok(Math.abs((onlyOutline?.lat ?? 0) - (center?.lat ?? 0)) < 1e-6);
  assert.ok(Math.abs((onlyOutline?.lng ?? 0) - (center?.lng ?? 0)) < 1e-6);

  assert.equal(chooseDestinationTarget(SIERRA, {
    destinations: [{
      primary: {
        formattedAddress: "Sierra View Ct, Lincoln, CA 95648, USA",
        structureType: "GROUNDS",
        location: { latitude: 1, longitude: 2 },
      },
      subDestinations: [{
        formattedAddress: "92 Sierra View Ct, Lincoln, CA 95648, USA",
        postalAddress: { addressLines: ["92 Sierra View Ct"] },
        structureType: "BUILDING",
        displayPolygon: squarePolygon(38.8915, -121.2935),
      }],
    }],
  }), null);

  assert.equal(chooseDestinationTarget(SIERRA, {
    destinations: [{
      primary: {
        formattedAddress: "90 Sierra View Ct, Lincoln, CA 95648, USA",
        structureType: "BUILDING",
        types: ["street_address"],
        location: { latitude: 1, longitude: 2 },
      },
      entrances: [{ location: { latitude: 1, longitude: 2 }, tags: ["PREFERRED"] }],
    }],
  }), null);

  const ravine = "1840 secret ravine pkwy, rocklin, ca";
  assert.equal(chooseDestinationTarget(ravine, {
    destinations: [{
      primary: {
        formattedAddress: "Secret Ravine Pkwy, Rocklin, CA 95765, USA",
        postalAddress: { addressLines: ["1840 Secret Ravine Pkwy"] },
        structureType: "POINT",
        types: ["route"],
        location: { latitude: 38.78, longitude: -121.24 },
      },
    }],
  }), null);
  assert.equal(chooseDestinationTarget(ravine, {
    destinations: [{
      primary: {
        formattedAddress: "1840 Secret Ravine Parkway, Rocklin, CA 95765, USA",
        structureType: "POINT",
        types: ["route", "geocode"],
        location: { latitude: 38.78, longitude: -121.24 },
      },
    }],
  }), null);

  const atlantic = "310 atlantic st, rocklin, ca";
  assert.equal(chooseDestinationTarget(atlantic, {
    destinations: [{
      primary: {
        formattedAddress: "Atlantic St, Rocklin, CA 95677, USA",
        postalAddress: { addressLines: ["310 Atlantic St"] },
        structureType: "POINT",
        types: ["route"],
        location: { latitude: 38.79, longitude: -121.23 },
      },
    }],
  }), null);
  assert.equal(chooseDestinationTarget(atlantic, {
    destinations: [{
      primary: {
        formattedAddress: "310 Pacific St, Rocklin, CA 95677, USA",
        structureType: "BUILDING",
        types: ["street_address"],
        location: { latitude: 38.79, longitude: -121.23 },
      },
    }],
  }), null);
  const atlanticHouse = chooseDestinationTarget(atlantic, {
    destinations: [{
      primary: {
        formattedAddress: "310 Atlantic Street, Rocklin, CA 95677, USA",
        structureType: "BUILDING",
        types: ["street_address"],
        location: { latitude: 38.7901, longitude: -121.235 },
      },
    }],
  });
  assert.equal(atlanticHouse?.kind, "rooftop");
  assert.equal(atlanticHouse?.lat, 38.7901);

  assert.equal(chooseGeocodeTarget({
    status: "OK",
    results: [{ geometry: { location_type: "ROOFTOP", location: { lat: 4, lng: 5 } } }],
  })?.navigation?.length, 0);
  assert.equal(chooseGeocodeTarget({
    status: "OK",
    results: [{ geometry: { location_type: "RANGE_INTERPOLATED", location: { lat: 4, lng: 5 } } }],
  }), null);
  assert.equal(chooseGeocodeTarget({
    status: "OK",
    results: [{ geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 4, lng: 5 } } }],
  }), null);
});

test("a building outline near Rocklin stays on the roof", () => {
  const lat = 38.65;
  const lng = -121.0;
  const north = 20 / 111320;
  const east = 15 / (111320 * Math.cos((lat * Math.PI) / 180));
  const polygon = {
    type: "Polygon",
    coordinates: [[
      [lng - east, lat - north],
      [lng + east, lat - north],
      [lng + east, lat + north],
      [lng - east, lat + north],
      [lng - east, lat - north],
    ]],
  };
  const centroid = outlineCentroid(polygon);
  assert.ok(centroid);
  const off = distanceMeters(centroid.lat, centroid.lng, lat, lng);
  assert.ok(off < 1, `centroid is ${off}m from the roof`);
});

test("the street photo is the nearest Google panorama within 30m, else 50m", () => {
  const target = { lat: 38.891, lng: -121.293 };
  const close = offsetByMeters(target.lat, target.lng, 18, 0);
  const mid = offsetByMeters(target.lat, target.lng, 42, 90);
  const far = offsetByMeters(target.lat, target.lng, 70, 180);
  const google = (id: string, point: { lat: number; lng: number }) => ({
    id, ...point, copyright: "© Google", date: "2024-06",
  });
  assert.equal(googlePanoNear(google("door", close), target, 30)?.id, "door");
  assert.equal(googlePanoNear(google("block", mid), target, 30), null);
  assert.equal(googlePanoNear(google("block", mid), target, 50)?.id, "block");
  assert.equal(googlePanoNear(google("away", far), target, 50), null);
  assert.equal(googlePanoNear({ id: "realtor", ...close, copyright: "© 2024 Hometown Realty", date: "2024-06" }, target, 30), null);
  assert.equal(isGoogleCopyright("© Google, Inc."), true);
  assert.equal(isGoogleCopyright(""), false);

  assert.equal(streetViewFov(15), 80);
  assert.equal(streetViewFov(100), 35);
  assert.equal(streetViewFov(100, CURB_FOV_MIN), 30);
  assert.equal(streetViewFov(15, CURB_FOV_MIN), 80);
  const fov = streetViewFov(30);
  assert.ok(fov >= 50 && fov <= 56, `expected about 53, got ${fov}`);

  const pinned = hybridMapUrl(38.8912, -121.2934, "test-key", true);
  assert.match(pinned, /maptype=hybrid/);
  assert.match(pinned, /zoom=19/);
  assert.match(pinned, /size=640x360/);
  assert.match(pinned, /scale=2/);
  assert.match(pinned, /markers=/);
  assert.equal(hybridMapUrl(38.8912, -121.2934, "test-key", false).includes("markers="), false);
});

test("a curb panorama is near the road and still within 120m of the house", () => {
  const house = { lat: 38.678, lng: -121.221 };
  const access = offsetByMeters(house.lat, house.lng, 90, 0);
  const at30 = offsetByMeters(access.lat, access.lng, CURB_PANO_RADIUS_M, 0);
  const past30 = offsetByMeters(access.lat, access.lng, CURB_PANO_RADIUS_M + 1, 0);
  const google = (id: string, point: { lat: number; lng: number }, copyright = "© Google") => ({
    id, ...point, copyright, date: "2023-04",
  });
  assert.ok(distanceMeters(at30.lat, at30.lng, access.lat, access.lng) <= CURB_PANO_RADIUS_M);
  assert.ok(distanceMeters(past30.lat, past30.lng, access.lat, access.lng) > CURB_PANO_RADIUS_M);
  assert.ok(distanceMeters(at30.lat, at30.lng, house.lat, house.lng) <= CURB_HOUSE_MAX_M);
  assert.equal(curbPanoNear(google("curb", at30), access, house)?.id, "curb");
  assert.equal(curbPanoNear(google("past-curb", past30), access, house), null);

  const farAccess = offsetByMeters(house.lat, house.lng, 100, 180);
  const at120 = offsetByMeters(house.lat, house.lng, CURB_HOUSE_MAX_M, 180);
  const past120 = offsetByMeters(house.lat, house.lng, CURB_HOUSE_MAX_M + 1, 180);
  assert.ok(distanceMeters(at120.lat, at120.lng, farAccess.lat, farAccess.lng) <= CURB_PANO_RADIUS_M);
  assert.ok(distanceMeters(past120.lat, past120.lng, farAccess.lat, farAccess.lng) <= CURB_PANO_RADIUS_M);
  assert.ok(distanceMeters(at120.lat, at120.lng, house.lat, house.lng) <= CURB_HOUSE_MAX_M);
  assert.ok(distanceMeters(past120.lat, past120.lng, house.lat, house.lng) > CURB_HOUSE_MAX_M);
  assert.equal(curbPanoNear(google("edge", at120), farAccess, house)?.id, "edge");
  assert.equal(curbPanoNear(google("too-far", past120), farAccess, house), null);
  assert.equal(curbPanoNear(google("user", at30, "© 2024 Hometown Realty"), access, house), null);
});
