import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renewalTerms } from "../src/lib/membership.ts";
import {
  activeIntroPriceCents,
  billedPriceCents,
  clearOrphanIntro,
  introAlreadyUsed,
  introCouponRedeemBy,
  introDiscount,
  introEndsAt,
  introStillOpen,
  planIntroSummary,
  serializePlanIntro,
  shortSha256,
  validatePlanIntro,
  withoutIntroPricing,
} from "../supabase/functions/_shared/membershipIntro.ts";
import { earlyCancelQuote } from "../supabase/functions/_shared/membershipVisit.ts";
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
  assert.match(sql, /intro_ends_at/);
  assert.match(checkout, /stripe\.coupons\.create/);
  assert.match(checkout, /stripeAccount: account/);
  assert.match(checkout, /discounts: \[\{ coupon: couponId \}\]/);
  assert.match(checkout, /max_redemptions: 1/);
  assert.match(checkout, /redeem_by: redeemBy/);
  assert.match(checkout, /shortSha256/);
  assert.match(checkout, /introAlreadyUsed/);
  assert.doesNotMatch(checkout, /allow_promotion_codes/);
  assert.doesNotMatch(checkout, /You can cancel online anytime after you join\.\n\n\$\{brand\}/);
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

test("intro_ends_at is 12 months or 1 year after start, and expires cleanly", () => {
  assert.equal(introEndsAt("2026-01-31T15:00:00.000Z", "month", 12)?.slice(0, 10), "2027-01-31");
  assert.equal(introEndsAt("2026-01-31T15:00:00.000Z", "month", 1)?.slice(0, 10), "2026-02-28");
  assert.equal(introEndsAt("2026-03-15T00:00:00.000Z", "year")?.slice(0, 10), "2027-03-15");
  const ends = "2027-01-02T00:00:00.000Z";
  assert.equal(introStillOpen(ends, new Date("2027-01-01T00:00:00.000Z")), true);
  assert.equal(introStillOpen(ends, new Date("2027-01-02T00:00:00.000Z")), false);
  const live = { price_cents: 1500, intro_price_cents: 995, intro_ends_at: "2099-01-01T00:00:00.000Z" };
  const expired = { price_cents: 1500, intro_price_cents: 995, intro_ends_at: "2020-01-01T00:00:00.000Z" };
  assert.equal(activeIntroPriceCents(live), 995);
  assert.equal(billedPriceCents(live), 995);
  assert.equal(activeIntroPriceCents(expired), null);
  assert.equal(billedPriceCents(expired), 1500);
});

test("remaining-month early cancel uses the intro price while the intro is open", () => {
  const ends = "2027-06-16T00:00:00.000Z";
  const now = new Date("2026-12-16T00:00:00.000Z");
  assert.deepEqual(earlyCancelQuote({
    mode: "remaining", minimumTermEndsAt: ends, monthlyPriceCents: 1500,
    introPriceCents: 995, introEndsAt: "2027-01-16T00:00:00.000Z", now,
  }), { state: "fee", cents: 5970 });
  assert.deepEqual(earlyCancelQuote({
    mode: "remaining", minimumTermEndsAt: ends, monthlyPriceCents: 1500,
    introPriceCents: 995, introEndsAt: "2026-12-01T00:00:00.000Z", now,
  }), { state: "fee", cents: 9000 });
});

test("a customer who already joined a plan does not get that plan's intro again", () => {
  const prior = [
    { plan_id: "care", status: "canceled", stripe_subscription_id: "sub_1" },
    { plan_id: "plus", status: "incomplete", stripe_subscription_id: null },
  ];
  assert.equal(introAlreadyUsed(prior, "care"), true);
  assert.equal(introAlreadyUsed(prior, "plus"), false);
  assert.equal(introAlreadyUsed([{ plan_id: "care", status: "incomplete", stripe_subscription_id: "sub_2" }], "care"), true);
  const hidden = withoutIntroPricing(CARE);
  assert.equal(hidden.monthly_intro_price_cents, null);
  assert.equal(hidden.yearly_intro_price_cents, null);
  const portal = readFileSync(new URL("../supabase/functions/_shared/membership.ts", import.meta.url), "utf8");
  const quote = readFileSync(new URL("../supabase/functions/quote-view/index.ts", import.meta.url), "utf8");
  assert.match(portal, /withoutIntroPricing/);
  assert.match(quote, /introAlreadyUsed/);
  assert.match(quote, /withoutIntroPricing/);
});

test("intro coupons expire in a day, redeem once, and idempotency keys hash the parameters", async () => {
  const redeemBy = introCouponRedeemBy(Date.parse("2027-01-02T03:10:00.000Z"));
  assert.equal(redeemBy, introCouponRedeemBy(Date.parse("2027-01-02T03:50:00.000Z")));
  assert.ok(redeemBy >= Math.floor(Date.parse("2027-01-02T03:10:00.000Z") / 1000) + 24 * 60 * 60);
  const a = await shortSha256(JSON.stringify({ name: "Care Plan intro", amount_off: 505, duration: "repeating", duration_in_months: 12, redeem_by_bucket: 1 }));
  const b = await shortSha256(JSON.stringify({ name: "Care Club intro", amount_off: 505, duration: "repeating", duration_in_months: 12, redeem_by_bucket: 1 }));
  const c = await shortSha256(JSON.stringify({ returnUrl: "https://portal.example/a", couponId: "co_1" }));
  const d = await shortSha256(JSON.stringify({ returnUrl: "https://quote.example/b", couponId: "co_1" }));
  assert.equal(a.length, 16);
  assert.notEqual(a, b);
  assert.notEqual(c, d);
  const checkout = readFileSync(new URL("../supabase/functions/_shared/membership.ts", import.meta.url), "utf8");
  assert.match(checkout, /max_redemptions: 1/);
  assert.match(checkout, /introCouponRedeemBy/);
  assert.match(checkout, /returnUrl: input\.returnUrl/);
  assert.match(checkout, /couponId,/);
});

test("signup email does not say cancel anytime when a minimum term is set", () => {
  const checkout = readFileSync(new URL("../supabase/functions/_shared/membership.ts", import.meta.url), "utf8");
  const send = checkout.slice(checkout.indexOf("if (input.sendEmail"), checkout.indexOf("return { url: session.url"));
  assert.match(send, /minMonths > 0 \? "" : "\\n\\nYou can cancel online anytime after you join\."/);
  assert.match(send, /After the minimum term you can cancel online/);
});
