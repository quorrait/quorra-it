import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("public booking creates a job, not only a lead", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0085_online_booking_assignment_gcal.sql", import.meta.url), "utf8");
  const create = readFileSync(new URL("../supabase/functions/book-create/index.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../supabase/functions/book-view/index.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/book.html", import.meta.url), "utf8");
  assert.match(sql, /book_public_job/);
  assert.match(sql, /assigned_to/);
  assert.match(sql, /pick_bookable_tech/);
  assert.match(create, /book_public_job/);
  assert.match(create, /syncCustomerContactQuietly/);
  assert.match(view, /hide_prices: true/);
  assert.match(page, /Book a visit/);
  assert.match(page, /c2410c/);
});

test("google calendar write path is in the repo and does not embed secrets", () => {
  const auth = readFileSync(new URL("../supabase/functions/gcal-auth-url/index.ts", import.meta.url), "utf8");
  const gcal = readFileSync(new URL("../supabase/functions/_shared/gcal.ts", import.meta.url), "utf8");
  assert.match(auth, /GOOGLE_CLIENT_ID/);
  assert.match(gcal, /calendar.events/);
  assert.doesNotMatch(gcal, /GOCSPX-/);
});

test("turning estimate options on does not always refill", () => {
  const form = readFileSync(new URL("../src/components/EstimateForm.tsx", import.meta.url), "utf8");
  assert.match(form, /Copy those lines first/);
  assert.match(form, /setTierRows\(\{ good: seed\.map/);
  assert.match(form, /Replace the current Good, Better, and Best lines/);
});
