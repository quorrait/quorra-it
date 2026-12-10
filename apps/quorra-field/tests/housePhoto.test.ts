import assert from "node:assert/strict";
import { test } from "node:test";
import { HOUSE_PHOTO_BUCKET, HOUSE_PHOTO_MAX_EDGE, fittedSize, housePhotoPath } from "../src/lib/housePhoto.ts";

test("a house photo is one jpeg per customer, capped at 1600px", () => {
  assert.equal(HOUSE_PHOTO_BUCKET, "house-photos");
  assert.equal(HOUSE_PHOTO_MAX_EDGE, 1600);
  assert.equal(
    housePhotoPath("11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"),
    "11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.jpg",
  );
  assert.equal(
    housePhotoPath("AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA", "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB"),
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.jpg",
  );
  assert.deepEqual(fittedSize(4032, 3024), { width: 1600, height: 1200 });
  assert.deepEqual(fittedSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fittedSize(1600, 900), { width: 1600, height: 900 });
  assert.deepEqual(fittedSize(900, 1600), { width: 900, height: 1600 });
  assert.deepEqual(fittedSize(0, 400), { width: 1, height: 1 });
  assert.ok(fittedSize(4000, 3000).width <= 1600);
  assert.ok(fittedSize(4000, 3000).height <= 1600);
  assert.ok(fittedSize(500, 400).width <= 500);
});
