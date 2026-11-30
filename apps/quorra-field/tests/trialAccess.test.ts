import assert from "node:assert/strict";
import { test } from "node:test";
import {
  billingTrialPhrases,
  checkoutTitle,
  emptyChargesNote,
  lockedPlanBanner,
  planCardButtonLabel,
  planCardShowsTrial,
  planPickerCta,
  planPickerHeading,
  trialAlreadyUsed,
} from "../src/lib/trialAccess.ts";

const START = /Start \d+-day free trial|Start your free trial|start a new free trial|Start free trial/i;

function noNewTrial(label: string, sub: Parameters<typeof billingTrialPhrases>[0]) {
  const phrases = billingTrialPhrases(sub).join("\n");
  assert.equal(START.test(phrases), false, `${label} offered a trial:\n${phrases}`);
  assert.equal(planCardShowsTrial(planPickerCta(sub) ?? ""), false);
}

test("a new account can start the 14-day trial", () => {
  assert.equal(trialAlreadyUsed(null), false);
  assert.equal(trialAlreadyUsed({ status: "none" }), false);
  assert.equal(planPickerCta(null), "Start");
  assert.equal(planPickerCta({ status: "none", comped: false }), "Start");
  assert.equal(planPickerHeading("Start"), "Choose your plan");
  assert.equal(planCardShowsTrial("Start"), true);
  assert.equal(planCardButtonLabel({ cta: "Start", planName: "Enterprise" }), "Start 14-day free trial");
  assert.equal(checkoutTitle({ status: "none" }), "Start your free trial");
  assert.match(lockedPlanBanner({ status: "none" }), /Start your free trial/);
});

test("a trial that was upgraded to Enterprise is not asked to start another trial", () => {
  const upgraded = {
    status: "active" as const,
    plan: "Enterprise",
    comped: false,
    trialing: false,
    trial_used_at: "2026-01-01T00:00:00.000Z",
    stripe_subscription_id: "sub_enterprise",
  };
  assert.equal(trialAlreadyUsed(upgraded), true);
  assert.equal(planPickerCta(upgraded), null);
  assert.equal(checkoutTitle(upgraded), "Subscribe");
  assert.equal(lockedPlanBanner(upgraded), "");
  assert.equal(emptyChargesNote(upgraded), "No charges yet.");
  noNewTrial("upgraded", upgraded);

  const stillTrialing = { ...upgraded, trialing: true };
  assert.equal(planPickerCta(stillTrialing), null);
  assert.match(emptyChargesNote(stillTrialing), /after your free trial ends/);
  noNewTrial("still trialing", stillTrialing);
});

test("a used trial, a previous subscription, or a dropped status never shows the trial button", () => {
  const cases = [
    { status: "none", trial_used_at: "2026-01-01T00:00:00.000Z" },
    { status: "none", stripe_subscription_id: "sub_old" },
    { status: "incomplete", trial_used_at: "2026-01-01T00:00:00.000Z", stripe_subscription_id: "sub_1" },
    { status: "past_due", stripe_subscription_id: "sub_1" },
    { status: "active", trialing: false, stripe_subscription_id: "sub_1" },
  ];
  for (const sub of cases) {
    assert.equal(trialAlreadyUsed(sub), true);
    const cta = planPickerCta(sub);
    if (cta) {
      assert.notEqual(cta, "Start");
      assert.equal(planCardShowsTrial(cta), false);
      assert.equal(START.test(planCardButtonLabel({ cta, planName: "Enterprise" })), false);
    }
    noNewTrial(sub.status ?? "row", sub);
  }
  assert.equal(planPickerCta({ status: "incomplete", stripe_subscription_id: "sub_1" }), "Subscribe");
  assert.equal(planPickerHeading("Subscribe"), "Choose a plan");
  assert.equal(planCardButtonLabel({ cta: "Subscribe", planName: "Enterprise" }), "Subscribe Enterprise");
  assert.match(lockedPlanBanner({ status: "incomplete", trial_used_at: "2026-01-01T00:00:00.000Z" }), /Choose a plan/);
});

test("a canceled plan is reactivated, not given another trial", () => {
  const canceled = { status: "canceled" as const, trial_used_at: "2026-01-01T00:00:00.000Z", stripe_subscription_id: "sub_1" };
  assert.equal(planPickerCta(canceled), "Reactivate");
  assert.equal(planPickerHeading("Reactivate"), "Reactivate your plan");
  assert.equal(checkoutTitle(canceled), "Reactivate your plan");
  assert.equal(planCardButtonLabel({ cta: "Reactivate", planName: "Enterprise" }), "Reactivate Enterprise");
  assert.match(lockedPlanBanner(canceled), /Reactivate a plan/);
  noNewTrial("canceled", canceled);
});

test("a complimentary Enterprise account is never offered a trial", () => {
  for (const sub of [
    { comped: true, status: "none" },
    { comped: true, status: "active", plan: "Enterprise" },
    { comped: true, status: "canceled", trialing: true, trial_used_at: null, stripe_subscription_id: null },
  ]) {
    assert.equal(trialAlreadyUsed(sub), true);
    assert.equal(planPickerCta(sub), null);
    assert.equal(checkoutTitle(sub), "Subscribe");
    assert.equal(lockedPlanBanner(sub), "");
    assert.equal(emptyChargesNote(sub), "No charges yet.");
    noNewTrial("comped", sub);
  }
});

test("the current plan button does not turn into a trial offer", () => {
  assert.equal(planCardButtonLabel({ cta: "Switch to", planName: "Enterprise", current: "Enterprise" }), "Your plan");
  assert.equal(planCardButtonLabel({ cta: "Start", planName: "Enterprise", busy: true }), "One moment...");
  assert.equal(planCardShowsTrial("Subscribe"), false);
  assert.equal(planCardShowsTrial("Reactivate"), false);
  assert.equal(planCardShowsTrial("Switch to"), false);
});
