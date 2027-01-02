import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renewalTerms } from "../src/lib/membership.ts";
import {
  clearOrphanIntro,
  introDiscount,
  planIntroSummary,
  serializePlanIntro,
  validatePlanIntro,
} from "../supabase/functions/_shared/membershipIntro.ts";
import { publicOfferedPlan } from "../supabase/functions/_shared/offeredPlans.ts";

const CARE = {
  name: "Care Plan",
  monthly_price_cents: 1500,
  yearly_price_cents: 15900,
  monthly_intro_price_cents: 995,
  monthly_intro_months: 12,
  yearly_intro_price_cents: 9900,
};

test("monthly intro builds a repeating Stripe coupon for the discount", () => {
  const intro = introDiscount(CARE, "month");
  assert.equal(intro.active, true);
  assert.equal(intro.discountCents, 505);
  assert.equal(intro.introMonths, 12);
  assert.deepEqual(intro.coupon, {
    amount_off: 505,
    currency: "usd",
    duration: "repeating",
    duration_in_months: 12,
    name: "Care Plan intro",
  });
});

test("yearly intro builds a once Stripe coupon for the first invoice", () => {
  const intro = introDiscount(CARE, "year");
  assert.equal(intro.active, true);
  assert.equal(intro.discountCents, 6000);
  assert.equal(intro.introMonths, null);
  assert.deepEqual(intro.coupon, {
    amount_off: 6000,
    currency: "usd",
    duration: "once",
    name: "Care Plan intro",
  });
});

test("a plan with no intro price does not create a coupon", () => {
  const intro = introDiscount({ name: "Care Plan", monthly_price_cents: 1500, yearly_price_cents: 15900 }, "month");
  assert.equal(intro.active, false);
  assert.equal(intro.coupon, null);
  assert.equal(intro.introPriceCents, null);
});

test("an intro price that is not cheaper than the regular price is ignored", () => {
  assert.equal(introDiscount({ ...CARE, monthly_intro_price_cents: 1500 }, "month").active, false);
  assert.equal(introDiscount({ ...CARE, monthly_intro_price_cents: 1600 }, "month").coupon, null);
  assert.equal(introDiscount({ ...CARE, yearly_intro_price_cents: 15900 }, "year").active, false);
  assert.equal(introDiscount({ ...CARE, yearly_intro_price_cents: 0 }, "year").coupon, null);
});

test("monthly intro months default to 12 and stay between 1 and 24", () => {
  assert.equal(introDiscount({ ...CARE, monthly_intro_months: null }, "month").introMonths, 12);
  assert.equal(introDiscount({ ...CARE, monthly_intro_months: 3 }, "month").coupon?.duration_in_months, 3);
  assert.equal(introDiscount({ ...CARE, monthly_intro_months: 40 }, "month").introMonths, 24);
});

test("renewal terms name both the intro price and the regular renewal price", () => {
  const monthly = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", introPriceCents: 995, introMonths: 12 });
  assert.match(monthly, /\$9\.95 every month for the first 12 months/);
  assert.match(monthly, /then renews automatically at \$15\.00 every month/);
  const yearly = renewalTerms({ planName: "Care Plan", priceCents: 15900, interval: "year", introPriceCents: 9900 });
  assert.match(yearly, /\$99\.00 for the first year/);
  assert.match(yearly, /then renews automatically at \$159\.00 every year/);
  const term = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", minimumMonths: 12, introPriceCents: 995, introMonths: 12 });
  assert.match(term, /\$9\.95 every month for the first 12 months/);
  assert.match(term, /minimum term of 12 months/);
  assert.match(term, /\$15\.00 every month/);
  const regular = renewalTerms({ planName: "Care Plan", priceCents: 15900, interval: "year" });
  assert.match(regular, /Care Plan renews automatically at \$159\.00 every year/);
  assert.doesNotMatch(regular, /first year/);
});

test("plan form validation and serialization keep intro prices below the regular price", () => {
  const draft = { monthly: "15.00", yearly: "159.00", monthlyIntro: "9.95", monthlyIntroMonths: "12", yearlyIntro: "99.00" };
  assert.equal(validatePlanIntro(draft), null);
  assert.deepEqual(serializePlanIntro(draft), {
    monthly_intro_price_cents: 995,
    monthly_intro_months: 12,
    yearly_intro_price_cents: 9900,
  });
  assert.equal(planIntroSummary({
    monthly_price_cents: 1500, yearly_price_cents: 15900,
    monthly_intro_price_cents: 995, monthly_intro_months: 12, yearly_intro_price_cents: 9900,
  }), "Monthly: $9.95/mo for 12 mos, then $15/mo · Yearly: $99 first year, then $159/yr");
  assert.match(validatePlanIntro({ ...draft, monthlyIntro: "15.00" }) ?? "", /less than the monthly price/);
  assert.match(validatePlanIntro({ ...draft, yearlyIntro: "0" }) ?? "", /more than \$0/);
  const cleared = clearOrphanIntro({ ...draft, monthly: "", yearly: "" });
  assert.equal(cleared.monthlyIntro, "");
  assert.equal(cleared.yearlyIntro, "");
  assert.deepEqual(serializePlanIntro(cleared), {
    monthly_intro_price_cents: null,
    monthly_intro_months: null,
    yearly_intro_price_cents: null,
  });
});

test("checkout, portal, and quote pages carry intro pricing through to the customer", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0091_membership_intro_pricing.sql", import.meta.url), "utf8");
  const checkout = readFileSync(new URL("../supabase/functions/_shared/membership.ts", import.meta.url), "utf8");
  const portal = readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  const quote = readFileSync(new URL("../public/quote.js", import.meta.url), "utf8");
  const manage = readFileSync(new URL("../supabase/functions/membership-manage/index.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../supabase/functions/quote-view/index.ts", import.meta.url), "utf8");
  assert.match(sql, /monthly_intro_price_cents/);
  assert.match(sql, /intro_price_cents/);
  assert.match(checkout, /stripe\.coupons\.create/);
  assert.match(checkout, /stripeAccount: account/);
  assert.match(checkout, /discounts: \[\{ coupon: couponId \}\]/);
  assert.doesNotMatch(checkout, /allow_promotion_codes/);
  assert.match(portal, /plan-pick/);
  assert.match(portal, /First 12 mos|First " \+ intro.months \+ " mos/);
  assert.match(quote, /plan-card/);
  assert.match(manage, /intro_price_cents/);
  assert.match(view, /monthly_intro_price_cents/);
  const plan = publicOfferedPlan({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: "Care Plan",
    monthly_price_cents: 1500,
    yearly_price_cents: 15900,
    monthly_intro_price_cents: 995,
    monthly_intro_months: 12,
    yearly_intro_price_cents: 9900,
  });
  assert.equal(plan?.monthly_intro_price_cents, 995);
  assert.equal(plan?.yearly_intro_price_cents, 9900);
});
