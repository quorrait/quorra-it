import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { offeredPlanPriceLabel, readOfferedPlanIds } from "../src/lib/offeredPlans.ts";
import { publicOfferedPlan, readOfferedPlanIds as readServerPlanIds } from "../supabase/functions/_shared/offeredPlans.ts";

const CARE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PLUS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("offered plan ids stay unique, capped, and ignore junk", () => {
  assert.deepEqual(readOfferedPlanIds(null), []);
  assert.deepEqual(readOfferedPlanIds([" care ", "care", "", 12, CARE]), ["care", CARE]);
  assert.equal(readOfferedPlanIds(Array.from({ length: 12 }, (_, i) => `plan-${i}`)).length, 8);
  assert.deepEqual(readServerPlanIds([CARE, "nope", CARE, PLUS]), [CARE, PLUS]);
  assert.equal(offeredPlanPriceLabel({ monthly_price_cents: 1500, yearly_price_cents: 15900 }, (c) => `$${(c / 100).toFixed(2)}`), "$15.00/mo · $159.00/yr");
});

test("a public plan payload keeps the membership catalog fields the quote page needs", () => {
  const plan = publicOfferedPlan({
    id: CARE, name: "Care Plan", description: "Yearly visit", perks: "Priority",
    monthly_price_cents: 1500, yearly_price_cents: 15900, monthly_intro_price_cents: 995, monthly_intro_months: 12, yearly_intro_price_cents: 9900, minimum_months: 12,
    early_cancel_mode: "flat", early_cancel_flat_cents: 5000, active: true,
  });
  assert.equal(plan?.name, "Care Plan");
  assert.equal(plan?.monthly_price_cents, 1500);
  assert.equal(plan?.monthly_intro_price_cents, 995);
  assert.equal(plan?.yearly_intro_price_cents, 9900);
  assert.equal(publicOfferedPlan({ id: CARE, name: "  " }), null);
});

test("estimates can offer membership plans and the customer quote shows them", () => {
  const form = readFileSync(new URL("../src/components/EstimateForm.tsx", import.meta.url), "utf8");
  const detail = readFileSync(new URL("../src/pages/EstimateDetail.tsx", import.meta.url), "utf8");
  const view = readFileSync(new URL("../supabase/functions/quote-view/index.ts", import.meta.url), "utf8");
  const checkout = readFileSync(new URL("../supabase/functions/membership-checkout/index.ts", import.meta.url), "utf8");
  const portal = readFileSync(new URL("../supabase/functions/portal-view/index.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/quote.js", import.meta.url), "utf8");
  const portalPage = readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../supabase/migrations/0084_estimate_offered_plans.sql", import.meta.url), "utf8");
  assert.match(form, /Offer membership \/ Care Plan options/);
  assert.match(form, /offered_plan_ids/);
  assert.match(detail, /Plans offered/);
  assert.match(view, /offered_plans/);
  assert.match(view, /can_join_plan/);
  assert.match(view, /featureOn\(est\.owner_id, "memberships"\)/);
  assert.match(checkout, /quote_t/);
  assert.match(checkout, /That plan is not offered on this quote/);
  assert.match(portal, /offers_plans/);
  assert.match(page, /Membership options/);
  assert.match(page, /You can still accept this quote without joining/);
  assert.match(page, /data-interval-pick/);
  assert.match(page, /quote_t/);
  assert.match(page, /membership-checkout/);
  assert.match(portalPage, /Plan options/);
  assert.match(sql, /offered_plan_ids/);
  assert.match(sql, /plan_allows\(new.owner_id, 'memberships'\)/);
  assert.match(sql, /Not applied from this repo/);
});
