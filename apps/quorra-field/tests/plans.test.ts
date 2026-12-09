import assert from "node:assert/strict";
import { test } from "node:test";
import { downgradeLoginMessage, FEATURE_PLAN, featureAllowed, normalizePlanId, planAllows, PLAN_FEATURES, PLAN_SEATS, resolvePlanId, seatLimit, type GatedFeature, type PlanId } from "../src/lib/plans.ts";

test("an unknown or legacy plan is Basic and is not unlimited", () => {
  for (const name of ["Quorra Dispatch", "", null, "price_123", "Gold"]) {
    assert.equal(normalizePlanId(name), "basic");
  }
  assert.equal(seatLimit("basic"), 1);
  assert.equal(planAllows("basic", "booking"), false);
  assert.equal(planAllows("basic", "qbo"), false);
  assert.equal(planAllows("basic", "custom_layout"), false);
  assert.equal(planAllows("basic", "booking_rules"), true);
});

test("named plans and Stripe price ids map to the same three plans", () => {
  assert.equal(normalizePlanId("Essentials"), "essentials");
  assert.equal(normalizePlanId("ENTERPRISE"), "enterprise");
  const priceIds = { basic: ["price_basic"], essentials: ["price_ess"], enterprise: ["price_ent", "price_ent_year"] };
  assert.equal(normalizePlanId("price_ent_year", { priceIds }), "enterprise");
  assert.equal(normalizePlanId("price_unknown", { priceIds }), "basic");
});

test("a trial keeps the plan that was picked", () => {
  assert.equal(normalizePlanId("Essentials"), "essentials");
  assert.equal(planAllows("essentials", "timesheets"), true);
  assert.equal(planAllows("essentials", "reminders"), true);
  assert.equal(planAllows("essentials", "custom_layout"), true);
  assert.equal(planAllows("essentials", "booking_rules"), true);
  assert.equal(planAllows("essentials", "qbo"), false);
  assert.equal(planAllows("essentials", "reports"), false);
  assert.equal(planAllows("essentials", "integrations"), false);
  assert.equal(planAllows("basic", "integrations"), false);
  assert.equal(planAllows("basic", "memberships"), false);
  assert.equal(planAllows("essentials", "memberships"), true);
  assert.equal(planAllows("enterprise", "memberships"), true);
  assert.equal(FEATURE_PLAN.memberships.name, "Essentials");
});

test("invoice layout starts at Essentials and open hours are on every plan", () => {
  const plans: PlanId[] = ["basic", "essentials", "enterprise"];
  for (const plan of plans) assert.equal(planAllows(plan, "booking_rules"), true);
  assert.equal(planAllows("basic", "custom_layout"), false);
  assert.equal(planAllows("essentials", "custom_layout"), true);
  assert.equal(planAllows("enterprise", "custom_layout"), true);
  assert.equal(planAllows("enterprise", "qbo"), true);
  assert.equal(planAllows("enterprise", "reports"), true);
  assert.equal(planAllows("enterprise", "integrations"), true);
  assert.equal(FEATURE_PLAN.custom_layout.name, "Essentials");
  assert.equal(FEATURE_PLAN.booking_rules.name, "Basic");
  assert.equal(FEATURE_PLAN.qbo.name, "Enterprise");
  assert.equal(FEATURE_PLAN.reports.name, "Enterprise");
  assert.equal(FEATURE_PLAN.integrations.name, "Enterprise");
  const locked: GatedFeature[] = ["qbo", "reports", "integrations"];
  for (const feature of locked) assert.equal(planAllows("essentials", feature), false);
  assert.equal(PLAN_FEATURES.enterprise.includes("custom_layout"), true);
  assert.equal(PLAN_FEATURES.basic.includes("booking_rules"), true);
});

test("a business override unlocks a feature without changing the plan or its seats", () => {
  assert.equal(planAllows("essentials", "qbo"), false);
  assert.equal(planAllows("essentials", "reports"), false);
  assert.equal(featureAllowed("essentials", "qbo", ["qbo", "reports"]), true);
  assert.equal(featureAllowed("essentials", "reports", ["qbo", "reports"]), true);
  assert.equal(featureAllowed("essentials", "qbo", []), false);
  assert.equal(featureAllowed("essentials", "qbo"), false);
  assert.equal(featureAllowed("essentials", "booking"), true);
  assert.equal(featureAllowed("basic", "reports", ["reports"]), true);
  assert.equal(featureAllowed("basic", "qbo", ["reports"]), false);
  assert.equal(featureAllowed("essentials", "integrations"), false);
  assert.equal(featureAllowed("essentials", "integrations", ["integrations"]), true);
  assert.equal(seatLimit("essentials"), 5);
});

test("comped, staff, and the sample demo are Enterprise", () => {
  assert.equal(normalizePlanId("Quorra Dispatch", { comped: true }), "enterprise");
  assert.equal(normalizePlanId("basic", { staff: true }), "enterprise");
  assert.equal(resolvePlanId("basic", { demo: true }), "enterprise");
  assert.equal(seatLimit("enterprise"), PLAN_SEATS.enterprise);
  assert.equal(PLAN_FEATURES.enterprise.includes("qbo"), true);
  assert.equal(PLAN_FEATURES.enterprise.includes("booking"), true);
});

test("downgrade is blocked with the login sentence", () => {
  assert.equal(downgradeLoginMessage(6, "basic"), "You have 6 logins; Basic allows 1. Deactivate 5 to switch.");
  assert.equal(downgradeLoginMessage(6, "essentials"), "You have 6 logins; Essentials allows 5. Deactivate 1 to switch.");
  assert.equal(downgradeLoginMessage(6, "enterprise"), null);
  assert.equal(downgradeLoginMessage(1, "basic"), null);
});
