import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { billingPhase, exportBillingNotice, EXPORT_BILLING_NOTE, graceDaysLeft } from "../src/lib/billingPhase.ts";

const DAY = 86400000;
const start = Date.parse("2026-11-01T00:00:00Z");

test("a failed payment is grace, then reviewer, and a cancel is never reviewer", () => {
  const due = { status: "past_due", past_due_since: new Date(start).toISOString(), comped: false };
  assert.equal(billingPhase(due, start + 2 * DAY), "grace");
  assert.equal(billingPhase(due, start + 8 * DAY), "reviewer");
  assert.equal(billingPhase(due, start + 36 * DAY), "reviewer");
  assert.equal(billingPhase(due, start + 37 * DAY), "closed");
  assert.equal(billingPhase({ status: "active", cancel_at_period_end: true, comped: false }, start), "ok");
  assert.equal(billingPhase({ status: "canceled", past_due_since: new Date(start).toISOString() }, start + 20 * DAY), "lapsed");
  assert.equal(billingPhase({ status: "past_due", comped: true, past_due_since: new Date(start).toISOString() }, start + 20 * DAY), "ok");
  assert.equal(graceDaysLeft(new Date(start).toISOString(), start + 3 * DAY), 4);
});

test("export billing copy is only for grace, read-only, and other unpaid phases", () => {
  const due = { status: "past_due" as const, past_due_since: new Date(start).toISOString(), comped: false };
  assert.equal(exportBillingNotice(billingPhase({ status: "active", comped: false })), false);
  assert.equal(exportBillingNotice(billingPhase({ status: "active", comped: false, trialing: true })), false);
  assert.equal(exportBillingNotice(billingPhase({ status: "active", cancel_at_period_end: true, comped: false })), false);
  assert.equal(exportBillingNotice(billingPhase({ status: "past_due", comped: true, past_due_since: new Date(start).toISOString() }, start + 20 * DAY)), false);
  assert.equal(exportBillingNotice(billingPhase(due, start + 2 * DAY)), true);
  assert.equal(exportBillingNotice(billingPhase(due, start + 8 * DAY)), true);
  assert.equal(exportBillingNotice(billingPhase(due, start + 40 * DAY)), true);
  assert.equal(exportBillingNotice(billingPhase({ status: "canceled" })), true);
  assert.equal(exportBillingNotice(billingPhase(null)), true);
  assert.equal(exportBillingNotice("grace", true), false);
  assert.equal(exportBillingNotice("ok", true), false);
  assert.equal(EXPORT_BILLING_NOTE, "Paying restores the ability to make changes.");

  const page = readFileSync(new URL("../src/pages/ExportData.tsx", import.meta.url), "utf8");
  assert.match(page, /billingReady && exportBillingNotice\(phase, isIOSNative\(\)\)/);
  assert.match(page, /notice && <Link to="\/billing">Update billing<\/Link>/);
  assert.doesNotMatch(page, /Paying restores the ability to make changes/);
});
