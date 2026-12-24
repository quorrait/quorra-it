import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { customerNameParts, joinCustomerName, normalizeCustomerNames, splitCustomerName } from "../src/lib/customerName.ts";
import { jobEvents } from "../src/lib/jobEvents.ts";

test("a full name splits on the first space, and a single word stays in first name", () => {
  assert.deepEqual(splitCustomerName("Jane Doe"), { first_name: "Jane", last_name: "Doe" });
  assert.deepEqual(splitCustomerName("  Mary Ann Smith  "), { first_name: "Mary", last_name: "Ann Smith" });
  assert.deepEqual(splitCustomerName("Pat"), { first_name: "Pat", last_name: "" });
  assert.deepEqual(splitCustomerName("   "), { first_name: "", last_name: "" });
  assert.equal(joinCustomerName("Jane", "Doe"), "Jane Doe");
  assert.equal(joinCustomerName("Pat", ""), "Pat");
});

test("saving first and last name rewrites the combined name", () => {
  assert.deepEqual(normalizeCustomerNames({ name: "Old Name", first_name: "Jane", last_name: "Doe" }), {
    name: "Jane Doe",
    first_name: "Jane",
    last_name: "Doe",
  });
  assert.deepEqual(normalizeCustomerNames({ name: "Pat" }), { name: "Pat", first_name: "Pat", last_name: "" });
  assert.deepEqual(customerNameParts({ name: "Greg Whitaker" }), { first_name: "Greg", last_name: "Whitaker" });
});

test("the name migration backfills parts and keeps name in sync", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0088_customer_names_private_notes_payment_date.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists first_name text/);
  assert.match(sql, /add column if not exists last_name text/);
  assert.match(sql, /split_customer_name/);
  assert.match(sql, /sync_customer_names/);
  assert.match(sql, /add column if not exists private_notes text/);
  assert.match(sql, /p_paid_at timestamptz default null/);
  assert.match(sql, /grant execute on function public\.record_payment\(uuid, int, text, timestamptz\) to authenticated/);
});

test("customer forms ask for first and last name", () => {
  const files = [
    "../src/components/CustomerForm.tsx",
    "../src/components/JobForm.tsx",
    "../src/components/EstimateForm.tsx",
    "../src/components/InvoiceForm.tsx",
  ];
  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(src, /First name/);
    assert.match(src, /Last name/);
  }
});

test("private job notes stay off customer-facing calendars and documents", () => {
  const events = jobEvents(
    [{
      id: "j1",
      customer_id: "c1",
      title: "Tune-up",
      description: "Filter size 16x25",
      private_notes: "Do not tell the customer about the cracked heat exchanger",
      address: "1 Main",
      status: "scheduled",
      start_at: "2026-12-24T16:00:00.000Z",
      end_at: "2026-12-24T18:00:00.000Z",
      assigned_to: "Jake",
    }],
    () => ({ id: "c1", name: "Jane Doe", phone: "555", email: "", address: "", notes: "" }),
  );
  assert.equal(events[0].description.includes("Filter size"), true);
  assert.equal(events[0].description.includes("cracked heat exchanger"), false);

  const surfaces = [
    "../src/lib/jobEvents.ts",
    "../src/lib/pdf.ts",
    "../supabase/functions/_shared/gcal.ts",
    "../supabase/functions/calendar-feed/index.ts",
    "../supabase/functions/portal-view/index.ts",
    "../supabase/functions/quote-view/index.ts",
    "../supabase/functions/send-document/index.ts",
    "../public/portal.js",
    "../public/quote.js",
  ];
  for (const file of surfaces) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /private_notes/);
  }
});

test("cash and check payments can record the chosen date", () => {
  const sheet = readFileSync(new URL("../src/components/PaySheet.tsx", import.meta.url), "utf8");
  const store = readFileSync(new URL("../src/lib/supabaseStore.ts", import.meta.url), "utf8");
  const job = readFileSync(new URL("../src/pages/JobDetail.tsx", import.meta.url), "utf8");
  assert.match(sheet, /Payment date/);
  assert.match(sheet, /paid_at: fromDateInput\(paidOn\)/);
  assert.match(store, /p_paid_at/);
  assert.match(job, /Private \/ Internal notes/);
  assert.match(job, /setEditCustomer\(true\)/);
});
