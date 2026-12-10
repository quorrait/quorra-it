import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HOUSE_VIEW_MISS_LIMIT,
  MARKER_NONE,
  MARKER_SATELLITE,
  addressKey,
  googleOutcome,
  imagePath,
  markerPath,
  metadataUrl,
  missingObject,
  missAllowed,
  normalizeAddress,
  pictureRequest,
  readMarker,
} from "../supabase/functions/_shared/houseView.ts";

const KEY = "c56a092e33fef672c4d8658e31ad4b17e8ceac569d5a88ca481846966d364fe5";

test("addresses that differ only by case or spacing share one cache key", async () => {
  assert.equal(normalizeAddress("  123  Main   ST "), "123 main st");
  assert.equal(normalizeAddress("\n\t123\tmain\tst\n"), "123 main st");
  const hash = await addressKey(normalizeAddress("  123  Main   ST "));
  assert.equal(hash, KEY);
  assert.equal(await addressKey("123 main st"), hash);
  assert.equal(imagePath(hash), `${hash}.jpg`);
  assert.equal(markerPath(hash), `${hash}.marker`);
  assert.notEqual(await addressKey("123 main st."), hash);
});

test("a normalized address is capped at 200 characters", () => {
  assert.equal(normalizeAddress(`  ${"A".repeat(250)}  `).length, 200);
  assert.equal(normalizeAddress("\n\t10   Oak\tAve\n"), "10 oak ave");
});

test("street view is used only when metadata is OK; otherwise the satellite fallback", () => {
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
