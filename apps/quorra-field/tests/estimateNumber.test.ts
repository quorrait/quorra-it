import assert from "node:assert/strict";
import { test } from "node:test";
import { nextEstimateNumber } from "../src/lib/estimateNumber.ts";

test("a new account starts at 1001 and later estimates continue from the highest number", () => {
  assert.equal(nextEstimateNumber([]), 1001);
  assert.equal(nextEstimateNumber([1174]), 1175);
  assert.equal(nextEstimateNumber([1004, 1174, 1057]), 1175);
  assert.equal(nextEstimateNumber([2001, 2002, 2007]), 2008);
  assert.equal(nextEstimateNumber(["1174"]), 1175);
});
