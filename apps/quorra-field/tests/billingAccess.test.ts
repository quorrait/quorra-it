import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  billingView,
  currentPlanLabel,
  loadOf,
  nextBillingSnapshot,
  subscriptionFromQuery,
  subscriptionFromReads,
} from "../src/lib/billingAccess.ts";

const DAY = 86400000;
const start = Date.parse("2026-11-01T00:00:00Z");
const trial = { status: "active" as const, trialing: true, comped: false, plan: "Essentials", past_due_since: null };

test("a failed subscription load does not lock or show unpaid banners", () => {
  const snap = nextBillingSnapshot({ confirmed: false, failed: false, sub: null }, { load: "error" });
  const view = billingView({ live: true, load: loadOf(snap), sub: snap.sub });
  assert.equal(loadOf(snap), "error");
  assert.equal(view.locked, false);
  assert.equal(view.paymentFailed, false);
  assert.equal(view.reviewer, false);
  assert.equal(view.pastDueNotice, false);
  assert.equal(view.showNoPlanYet, false);
  assert.equal(currentPlanLabel("error", null, null), null);
});

test("a subscription that is still loading does not lock", () => {
  const view = billingView({ live: true, load: "loading", sub: null });
  assert.equal(view.locked, false);
  assert.equal(view.phase, "ok");
  assert.equal(view.paymentFailed, false);
  assert.equal(view.pastDueNotice, false);
  assert.equal(view.showNoPlanYet, false);
  assert.equal(currentPlanLabel("loading", null, null), null);
});

test("a confirmed missing subscription locks without a failed-payment banner", () => {
  const once = subscriptionFromReads([{ data: null, error: null }], "user-1");
  assert.equal(once.load, "error");
  assert.equal(billingView({ live: true, load: "error", sub: null }).locked, false);
  const read = subscriptionFromReads([{ data: null, error: null }, { data: null, error: null }], "user-1");
  const snap = nextBillingSnapshot({ confirmed: false, failed: false, sub: null }, read);
  const view = billingView({ live: true, load: loadOf(snap), sub: snap.sub });
  assert.equal(view.locked, true);
  assert.equal(view.phase, "lapsed");
  assert.equal(view.paymentFailed, false);
  assert.equal(view.pastDueNotice, false);
  assert.equal(view.showNoPlanYet, true);
  assert.equal(currentPlanLabel("ready", null, null), "No plan yet");
  const recovered = subscriptionFromReads([{ data: null, error: null }, { data: trial, error: null }], "user-1");
  assert.deepEqual(recovered, { load: "ready", sub: trial });
  assert.equal(billingView({ live: true, load: "ready", sub: trial }).locked, false);
});

test("a past due plan shows the failed payment banner and stays open during grace", () => {
  const sub = { status: "past_due" as const, past_due_since: new Date(start).toISOString(), comped: false, plan: "Essentials" };
  const view = billingView({ live: true, load: "ready", sub }, start + 2 * DAY);
  assert.equal(view.locked, false);
  assert.equal(view.phase, "grace");
  assert.equal(view.paymentFailed, true);
  assert.equal(view.pastDueNotice, true);
  assert.equal(view.reviewer, false);
  assert.equal(currentPlanLabel("ready", sub, "Essentials"), "Essentials");
});

test("an active trial stays unlocked with no failed-payment banner", () => {
  const view = billingView({ live: true, load: "ready", sub: trial });
  assert.equal(view.locked, false);
  assert.equal(view.phase, "ok");
  assert.equal(view.paymentFailed, false);
  assert.equal(view.pastDueNotice, false);
  assert.equal(view.showNoPlanYet, false);
  assert.equal(currentPlanLabel("ready", trial, "Essentials"), "Essentials");
});

test("a later read error keeps the active trial instead of clearing it", () => {
  const kept = nextBillingSnapshot({ confirmed: true, failed: false, sub: trial }, { load: "error" });
  const view = billingView({ live: true, load: loadOf(kept), sub: kept.sub });
  assert.equal(kept.sub, trial);
  assert.equal(view.locked, false);
  assert.equal(view.paymentFailed, false);
  assert.equal(currentPlanLabel(loadOf(kept), kept.sub, "Essentials"), "Essentials");
});

test("an empty read with no session is a failed load, including after a local sign-out", () => {
  assert.deepEqual(subscriptionFromQuery({ data: null, error: null }, null), { load: "error" });
  assert.deepEqual(subscriptionFromQuery({ data: null, error: null }, ""), { load: "error" });
  assert.deepEqual(subscriptionFromQuery({ data: null, error: { message: "JWT expired" } }, "user-1"), { load: "error" });
  const wiped = nextBillingSnapshot(
    { confirmed: true, failed: false, sub: trial },
    subscriptionFromQuery({ data: null, error: null }, null),
  );
  assert.equal(wiped.sub, trial);
  assert.equal(billingView({ live: true, load: loadOf(wiped), sub: wiped.sub }).locked, false);
  const first = nextBillingSnapshot(
    { confirmed: false, failed: false, sub: null },
    subscriptionFromQuery({ data: null, error: null }, null),
  );
  assert.equal(billingView({ live: true, load: loadOf(first), sub: first.sub }).locked, false);
  assert.equal(currentPlanLabel(loadOf(first), first.sub, null), null);
});

test("the shell locks only from a settled subscription read", () => {
  const app = readFileSync(new URL("../src/lib/app.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../src/components/Layout.tsx", import.meta.url), "utf8");
  const billing = readFileSync(new URL("../src/pages/Billing.tsx", import.meta.url), "utf8");
  assert.match(app, /subscriptionFromReads\(reads, still\)/);
  assert.match(app, /nextBillingSnapshot\(/);
  assert.match(app, /billingView\(/);
  assert.doesNotMatch(app, /setSubscription\(\(sub\.data as Subscription \| null\) \?\? null\)/);
  assert.match(layout, /paymentFailed && subscription\?\.status === "past_due"/);
  assert.match(billing, /if \(loading \|\| !billingReady\)/);
  assert.match(billing, /currentPlanLabel\(/);
  assert.match(billing, /pastDueNotice &&/);
});
