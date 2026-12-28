import { test } from "node:test";
import assert from "node:assert/strict";
import { readableInk, readableOn } from "../src/lib/readableInk";

test("readableInk picks the text color with better contrast", () => {
  assert.equal(readableInk("#000000"), "#ffffff");
  assert.equal(readableInk("#0f2742"), "#ffffff");
  assert.equal(readableInk("#f2c94c"), "#0f1720");
  assert.equal(readableInk("#ffffff"), "#0f1720");
  assert.equal(readableInk("nonsense"), "#ffffff");
  assert.equal(readableInk("#fff"), "#0f1720");
  assert.equal(readableInk("#000"), "#ffffff");
});

test("readableOn keeps good colors and darkens mid-tones until text reads at 4.5:1", () => {
  assert.deepEqual(readableOn("#0f2742"), { background: "#0f2742", color: "#ffffff" });
  const mid = readableOn("#8b5cf6");
  assert.notEqual(mid.background, "#8b5cf6");
  assert.equal(mid.color, "#ffffff");
});
