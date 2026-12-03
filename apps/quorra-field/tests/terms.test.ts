import assert from "node:assert/strict";
import { test } from "node:test";
import { TERMS_VERSION, acceptedTerms } from "../supabase/functions/_shared/terms.ts";

test("signup acceptance is an explicit yes, and the stored version is the November 2026 policy", () => {
  assert.equal(TERMS_VERSION, "2026-11-10");
  assert.equal(acceptedTerms(true), true);
  assert.equal(acceptedTerms("true"), true);
  assert.equal(acceptedTerms("1"), true);
  assert.equal(acceptedTerms(false), false);
  assert.equal(acceptedTerms("yes"), false);
  assert.equal(acceptedTerms(undefined), false);
});
