import assert from "node:assert/strict";
import { test } from "node:test";
import {
  localStatusForStripe,
  monthlyPromoCoupon,
  nextTrialUsedAt,
  prorationForPlanChange,
  PROMO_MONTHS,
  shouldGrantTrial,
  statusAfterBillingEvent,
  stripeSchedulePhases,
  subscriptionPatchAfterPlanChange,
  trialPromoPhases,
} from "../supabase/functions/_shared/trialOffer.ts";

const open = { emailSeen: false, cardSeen: false, customerSeen: false, priorSubscription: false, trialUsed: false };

test("a second trial is refused for the same email, card, customer, or earlier subscription", () => {
  assert.equal(shouldGrantTrial(open), true);
  assert.equal(shouldGrantTrial({ ...open, emailSeen: true }), false);
  assert.equal(shouldGrantTrial({ ...open, cardSeen: true }), false);
  assert.equal(shouldGrantTrial({ ...open, customerSeen: true }), false);
  assert.equal(shouldGrantTrial({ ...open, priorSubscription: true }), false);
  assert.equal(shouldGrantTrial({ ...open, trialUsed: true }), false);
});

test("monthly trial promo starts after the trial and keeps the same end date", () => {
  const trialEnd = 1_800_000_000;
  const phases = trialPromoPhases({ priceId: "price_m", interval: "month", trialEnd, promoCoupon: "DISPATCH_LAUNCH_50_3MO" });
  assert.equal(phases.length, 3);
  assert.equal(phases[0].trialEndsAt, trialEnd);
  assert.equal(phases[0].coupon, null);
  assert.equal(phases[1].iterations, PROMO_MONTHS);
  assert.equal(phases[1].coupon, "DISPATCH_LAUNCH_50_3MO");
  assert.equal(phases[1].trialEndsAt, undefined);
  assert.equal(phases[2].coupon, null);
  assert.equal(phases[2].iterations, undefined);

  const stripe = stripeSchedulePhases(phases, 1_700_000_000);
  assert.equal(stripe[0].start_date, 1_700_000_000);
  assert.equal(stripe[0].end_date, trialEnd);
  assert.equal(stripe[0].trial_end, trialEnd);
  assert.equal(stripe[0].proration_behavior, "none");
  assert.equal(stripe[0].discounts, "");
  assert.deepEqual(stripe[1].discounts, [{ coupon: "DISPATCH_LAUNCH_50_3MO" }]);
  assert.equal(stripe[1].iterations, 3);
  assert.equal(stripe[2].discounts, "");
});

test("annual trial uses the discounted annual price and no monthly coupon", () => {
  const phases = trialPromoPhases({ priceId: "price_y", interval: "year", trialEnd: 50, promoCoupon: "DISPATCH_LAUNCH_50_3MO" });
  assert.equal(phases.length, 2);
  assert.equal(phases[0].trialEndsAt, 50);
  assert.equal(phases[1].coupon, null);
  assert.equal(phases[1].iterations, undefined);
  assert.equal(monthlyPromoCoupon("year", "DISPATCH_LAUNCH_50_3MO"), "");
  assert.equal(monthlyPromoCoupon("month", "  COUPON  "), "COUPON");
  assert.equal(monthlyPromoCoupon("month", ""), "");
});

test("an upgrade does not drop an active plan to none or incomplete", () => {
  assert.equal(localStatusForStripe("trialing"), "active");
  assert.equal(statusAfterBillingEvent("active", "active"), "active");
  assert.equal(statusAfterBillingEvent("active", "trialing"), "active");
  assert.equal(statusAfterBillingEvent("active", "incomplete"), "active");
  assert.equal(statusAfterBillingEvent("past_due", "incomplete"), "past_due");
  assert.equal(statusAfterBillingEvent("none", "active"), "active");
  assert.equal(statusAfterBillingEvent("active", "canceled"), "canceled");
  assert.notEqual(statusAfterBillingEvent("active", "incomplete"), "none");
  assert.notEqual(statusAfterBillingEvent("active", "trialing"), "none");
});

test("moving from a trial to a paid plan records the trial and does not clear it", () => {
  const now = "2026-06-01T00:00:00.000Z";
  const first = "2026-01-01T00:00:00.000Z";
  assert.equal(nextTrialUsedAt({ previous: null, previousStatus: "active", stripeStatus: "active", hasSubscriptionId: true, now }), now);
  assert.equal(nextTrialUsedAt({ previous: null, previousStatus: "none", stripeStatus: "trialing", hasSubscriptionId: true, now }), now);
  assert.equal(nextTrialUsedAt({ previous: first, previousStatus: "active", stripeStatus: "active", hasSubscriptionId: true, now }), first);
  assert.equal(nextTrialUsedAt({ previous: null, previousStatus: "none", stripeStatus: "incomplete", hasSubscriptionId: true, now }), null);
  assert.equal(nextTrialUsedAt({ previous: null, previousStatus: "active", stripeStatus: "incomplete", hasSubscriptionId: true, now }), now);
  assert.equal(nextTrialUsedAt({ previous: null, previousStatus: "canceled", stripeStatus: "canceled", hasSubscriptionId: true, now }), now);
});

test("a plan change keeps access, records the trial, and leaves a complimentary account alone", () => {
  const now = "2026-06-01T00:00:00.000Z";
  const patch = subscriptionPatchAfterPlanChange({
    previous: { status: "active", trial_used_at: null, comped: false, trialing: true },
    stripeStatus: "trialing",
    plan: "Enterprise",
    trialing: true,
    subscriptionId: "sub_1",
    applyPlanNow: true,
    now,
  });
  assert.equal(patch?.status, "active");
  assert.equal(patch?.plan, "Enterprise");
  assert.equal(patch?.trialing, true);
  assert.equal(patch?.trial_used_at, now);
  assert.equal(patch?.stripe_subscription_id, "sub_1");
  assert.equal(patch && "none" in patch ? patch.none : undefined, undefined);

  const kept = subscriptionPatchAfterPlanChange({
    previous: { status: "active", trial_used_at: "2026-01-01T00:00:00.000Z", comped: false, trialing: true },
    stripeStatus: "incomplete",
    plan: "Enterprise",
    trialing: false,
    subscriptionId: "sub_1",
    applyPlanNow: true,
    now,
  });
  assert.equal(kept?.status, "active");
  assert.equal(kept?.trialing, true);
  assert.equal(kept?.trial_used_at, "2026-01-01T00:00:00.000Z");
  assert.equal(kept?.plan, "Enterprise");

  const later = subscriptionPatchAfterPlanChange({
    previous: { status: "active", trial_used_at: "2026-01-01T00:00:00.000Z", comped: false, trialing: false },
    stripeStatus: "active",
    plan: "Basic",
    trialing: false,
    subscriptionId: "sub_1",
    applyPlanNow: false,
    now,
  });
  assert.equal(later?.plan, undefined);
  assert.equal(later?.status, "active");
  assert.equal(later?.trial_used_at, "2026-01-01T00:00:00.000Z");

  assert.equal(subscriptionPatchAfterPlanChange({
    previous: { status: "active", comped: true, trialing: false },
    stripeStatus: "active",
    plan: "Enterprise",
    trialing: false,
    subscriptionId: "sub_1",
    applyPlanNow: true,
    now,
  }), null);
});

test("a plan change during a trial never invoices, including an upgrade", () => {
  assert.equal(prorationForPlanChange("trialing", true), "none");
  assert.equal(prorationForPlanChange("trialing", false), "none");
  assert.equal(prorationForPlanChange("active", true), "always_invoice");
  assert.equal(prorationForPlanChange("active", false), "schedule");
  assert.equal(prorationForPlanChange("past_due", true), "always_invoice");
});
