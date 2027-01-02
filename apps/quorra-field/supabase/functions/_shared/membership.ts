// Memberships bill the contractor's connected Stripe account. No application fee.
// public.subscriptions and the billing-* functions are Quorra's own SaaS billing. Do not mix them.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import type Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { notifyAccount } from "./alert.ts";
import { emailHtml } from "./emailTemplate.ts";
import { sendEmail } from "./notify.ts";
import { appUrl, HttpError } from "./util.ts";
import { clientStripeMessage } from "./stripeError.ts";
import { getStyle } from "./templates.ts";
import { checkoutBrandFromAccount, createBrandedCheckout } from "./connectBranding.ts";
import { endsMembershipNow, invoicePaymentRefs, refundRequestCents, RefundAmountError } from "./membershipMoney.ts";
import { customerManageUrl, managePlanAgainSentence } from "./managePlan.ts";
import { PUBLIC_SITE_URL } from "./publicUrl.ts";
import { earlyCancelQuote, membershipYearStart, minimumTermEndsAt, minimumTermMessage, minimumTermStillOpen, type EarlyCancelQuote } from "./membershipVisit.ts";
import { checkoutPaidUrl } from "./safeUrl.ts";
import { activeIntroPriceCents, introAlreadyUsed, introCouponRedeemBy, introDiscount, introEndsAt, introStillOpen, renewalTerms as introRenewalTerms, shortSha256, withoutIntroPricing } from "./membershipIntro.ts";

export { introDiscount, clampIntroMonths, introEndsAt, introStillOpen, introAlreadyUsed } from "./membershipIntro.ts";

export const TERMS_VERSION = "ca-auto-renew-2026";

export type MemberInterval = "month" | "year";

type Db = SupabaseClient;
type Row = Record<string, unknown>;

export function renewalTerms(planName: string, priceCents: number, interval: MemberInterval, minimumMonths?: number | null, early?: { mode?: unknown; flatCents?: number | null }, intro?: { priceCents?: number | null; months?: number | null } | null): string {
  return introRenewalTerms(planName, priceCents, interval, minimumMonths, early, intro);
}

export async function withStripe<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const err = e as { type?: string; message?: string; statusCode?: number };
    if (err?.type && err.message) {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 502;
      throw new HttpError(status, clientStripeMessage(err.message));
    }
    throw e;
  }
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function longDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Los_Angeles" });
}

function addMonthsYmd(months: number): string {
  const d = new Date();
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

export function membershipStatus(stripeStatus: string): "incomplete" | "active" | "past_due" | "canceled" {
  if (stripeStatus === "active" || stripeStatus === "trialing") return "active";
  if (stripeStatus === "past_due" || stripeStatus === "unpaid" || stripeStatus === "paused") return "past_due";
  if (stripeStatus === "canceled" || stripeStatus === "incomplete_expired") return "canceled";
  return "incomplete";
}

function periodEndIso(sub: { current_period_end?: number | null; items?: { data?: { current_period_end?: number | null }[] } }): string | null {
  const unix = sub.current_period_end || sub.items?.data?.[0]?.current_period_end || null;
  if (!unix) return null;
  return new Date(unix * 1000).toISOString();
}

function subscriptionIdOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value && typeof (value as { id?: unknown }).id === "string") return (value as { id: string }).id;
  return null;
}

function invoiceSubscriptionId(inv: Record<string, unknown>): string | null {
  const direct = subscriptionIdOf(inv.subscription);
  if (direct) return direct;
  const parent = inv.parent as { subscription_details?: { subscription?: unknown } } | undefined;
  return subscriptionIdOf(parent?.subscription_details?.subscription);
}

async function businessFor(db: Db, ownerId: string): Promise<Row> {
  const { data, error } = await db.from("business").select("name,phone,email,email_templates,doc_settings,lead_form,stripe_account_id,stripe_connected,membership_portal_config_id").eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Business not found");
  return data as Row;
}

function requireConnected(biz: Row): string {
  const account = String(biz.stripe_account_id ?? "");
  if (!account || biz.stripe_connected !== true) {
    throw new HttpError(400, "Connect Stripe in Integrations before selling memberships. Charges go to your Stripe account.");
  }
  return account;
}

async function loadPlan(db: Db, ownerId: string, planId: string): Promise<Row> {
  const { data, error } = await db.from("membership_plans").select("*").eq("id", planId).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Membership plan not found");
  return data as Row;
}

async function loadCustomer(db: Db, ownerId: string, customerId: string): Promise<Row> {
  const { data, error } = await db.from("customers").select("id,name,email,phone,portal_token").eq("id", customerId).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, "Customer not found");
  return data as Row;
}

function planPrice(plan: Row, interval: MemberInterval): number {
  const cents = interval === "year" ? plan.yearly_price_cents : plan.monthly_price_cents;
  if (typeof cents !== "number") throw new HttpError(400, interval === "year" ? "This plan has no yearly price." : "This plan has no monthly price.");
  return cents;
}

async function ensureProduct(stripe: Stripe, account: string, plan: Row): Promise<string> {
  const name = String(plan.name);
  const description = [plan.description, plan.perks].map((s) => String(s ?? "").trim()).filter(Boolean).join("\n").slice(0, 500) || undefined;
  let productId = String(plan.stripe_product_id ?? "");
  let replaced = false;
  if (productId) {
    try {
      await stripe.products.update(productId, { name, description }, { stripeAccount: account });
      return productId;
    } catch {
      replaced = true;
      productId = "";
    }
  }
  const created = await stripe.products.create(
    { name, description, metadata: { membership_plan_id: String(plan.id), kind: "membership" } },
    { stripeAccount: account, idempotencyKey: replaced ? `mprod-${plan.id}-b` : `mprod-${plan.id}` },
  );
  return created.id;
}

async function ensurePrice(stripe: Stripe, db: Db, account: string, plan: Row, interval: MemberInterval): Promise<{ priceId: string; productId: string; cents: number }> {
  const cents = planPrice(plan, interval);
  const productId = await ensureProduct(stripe, account, plan);
  const column = interval === "year" ? "stripe_price_year_id" : "stripe_price_month_id";
  const existingId = String(plan[column] ?? "");
  if (existingId) {
    try {
      const price = await stripe.prices.retrieve(existingId, { stripeAccount: account });
      if (price.unit_amount === cents && price.active && price.recurring?.interval === interval) {
        if (productId !== plan.stripe_product_id) {
          await db.from("membership_plans").update({ stripe_product_id: productId }).eq("id", plan.id);
        }
        return { priceId: existingId, productId, cents };
      }
      if (price.active) await stripe.prices.update(existingId, { active: false }, { stripeAccount: account });
    } catch {
      /* create a replacement price */
    }
  }
  const created = await stripe.prices.create(
    {
      product: productId,
      currency: "usd",
      unit_amount: cents,
      recurring: { interval },
      metadata: { membership_plan_id: String(plan.id), interval },
    },
    { stripeAccount: account, idempotencyKey: `mprice-${plan.id}-${interval}-${cents}-${existingId || "new"}` },
  );
  await db.from("membership_plans").update({ stripe_product_id: productId, [column]: created.id }).eq("id", plan.id);
  plan.stripe_product_id = productId;
  plan[column] = created.id;
  return { priceId: created.id, productId, cents };
}

async function ensureStripeCustomer(stripe: Stripe, account: string, customer: Row, existing: string | null): Promise<string> {
  if (existing) {
    try {
      const found = await stripe.customers.retrieve(existing, { stripeAccount: account });
      if (!("deleted" in found) || !found.deleted) return existing;
    } catch {
      /* create a new customer */
    }
  }
  const email = String(customer.email ?? "").trim();
  const created = await stripe.customers.create(
    {
      name: String(customer.name ?? ""),
      email: email || undefined,
      metadata: { customer_id: String(customer.id), kind: "membership" },
    },
    { stripeAccount: account },
  );
  return created.id;
}

export interface CheckoutInput {
  ownerId: string;
  customerId: string;
  planId: string;
  interval: MemberInterval;
  /** True when the customer checked the auto-renew box. Staff-sent links set this on payment instead. */
  termsAccepted: boolean;
  servicePlanId?: string | null;
  returnUrl: string;
  sendEmail?: boolean;
}

export async function startMembershipCheckout(stripe: Stripe, db: Db, input: CheckoutInput): Promise<{ url: string; membershipId: string; intro_price_cents: number | null; intro_months: number | null; intro_ends_at: string | null }> {
  const biz = await businessFor(db, input.ownerId);
  const account = requireConnected(biz);
  const plan = await loadPlan(db, input.ownerId, input.planId);
  if (plan.active === false) throw new HttpError(400, "This membership plan is not offered right now.");
  const customer = await loadCustomer(db, input.ownerId, input.customerId);
  const cents = planPrice(plan, input.interval);
  const { data: priorRows, error: priorErr } = await db.from("memberships").select("id,plan_id,status,stripe_subscription_id").eq("customer_id", input.customerId).eq("plan_id", input.planId);
  if (priorErr) throw priorErr;
  const introEligible = !introAlreadyUsed((priorRows ?? []) as Row[], input.planId);
  const intro = introEligible ? introDiscount(plan, input.interval) : introDiscount({ ...plan, monthly_intro_price_cents: null, yearly_intro_price_cents: null }, input.interval);
  const introSnap = { priceCents: intro.introPriceCents, months: intro.introMonths };
  if (input.servicePlanId) {
    const { data: sp, error } = await db.from("service_plans").select("id").eq("id", input.servicePlanId).eq("owner_id", input.ownerId).eq("customer_id", input.customerId).maybeSingle();
    if (error) throw error;
    if (!sp) throw new HttpError(400, "That service plan is not this customer's.");
  }
  const { data: open, error: openErr } = await db.from("memberships").select("*").eq("customer_id", input.customerId).in("status", ["incomplete", "active", "past_due"]).maybeSingle();
  if (openErr) throw openErr;
  if (open && (open.status === "active" || open.status === "past_due")) {
    throw new HttpError(409, "This customer already has a membership. Cancel it before starting another.");
  }

  const now = new Date().toISOString();
  const patch = {
    owner_id: input.ownerId,
    customer_id: input.customerId,
    plan_id: input.planId,
    status: "incomplete",
    interval: input.interval,
    price_cents: cents,
    intro_price_cents: intro.active ? intro.introPriceCents : null,
    intro_months: intro.active ? intro.introMonths : null,
    intro_ends_at: intro.active ? introEndsAt(now, input.interval, intro.introMonths) : null,
    service_plan_id: input.servicePlanId || (open?.service_plan_id ?? null),
    terms_accepted_at: input.termsAccepted ? (open?.terms_accepted_at ?? now) : (open?.terms_accepted_at ?? null),
    terms_version: input.termsAccepted ? TERMS_VERSION : (open?.terms_version ?? null),
    cancel_at_period_end: false,
  };
  let membership = open as Row | null;
  if (membership) {
    const { data, error } = await db.from("memberships").update(patch).eq("id", membership.id).select("*").single();
    if (error) throw error;
    membership = data as Row;
  } else {
    const { data, error } = await db.from("memberships").insert(patch).select("*").single();
    if (error) {
      if ((error as { code?: string }).code === "23505") throw new HttpError(409, "This customer already has a membership. Cancel it before starting another.");
      throw error;
    }
    membership = data as Row;
  }

  const stripeCustomerId = await withStripe(() => ensureStripeCustomer(stripe, account, customer, String(membership?.stripe_customer_id ?? "") || null));
  const priced = await withStripe(() => ensurePrice(stripe, db, account, plan, input.interval));
  const minMonths = input.interval === "month" ? Math.floor(Number(plan.minimum_months) || 0) : 0;
  const termEnds = minMonths > 0 ? minimumTermEndsAt(now, minMonths) : null;
  const earlyMode = minMonths > 0 ? (plan.early_cancel_mode === "flat" || plan.early_cancel_mode === "remaining" ? plan.early_cancel_mode : "none") : "none";
  const earlyFlat = earlyMode === "flat" ? Math.floor(Number(plan.early_cancel_flat_cents) || 0) : null;
  const early = { mode: earlyMode, flatCents: earlyFlat };
  const meta = {
    kind: "membership",
    owner_id: input.ownerId,
    customer_id: input.customerId,
    plan_id: input.planId,
    membership_id: String(membership.id),
    ...(minMonths > 0 && termEnds ? { minimum_months: String(minMonths), minimum_term_ends_at: termEnds, early_cancel_mode: earlyMode } : {}),
  };
  const back = input.returnUrl;
  const success = checkoutPaidUrl(`${back}${back.includes("?") ? "&" : "?"}membership=1`);
  const hour = new Date().toISOString().slice(0, 13);
  const brand = await checkoutBrandFromAccount(biz, () => stripe.accounts.retrieve(account));
  let couponId: string | null = null;
  if (intro.active && intro.coupon) {
    const redeemBy = introCouponRedeemBy();
    const couponParams = {
      amount_off: intro.coupon.amount_off,
      currency: intro.coupon.currency,
      duration: intro.coupon.duration,
      ...(intro.coupon.duration_in_months ? { duration_in_months: intro.coupon.duration_in_months } : {}),
      name: intro.coupon.name,
      max_redemptions: 1,
      redeem_by: redeemBy,
    };
    const couponHash = await shortSha256(JSON.stringify({
      name: couponParams.name,
      amount_off: couponParams.amount_off,
      duration: couponParams.duration,
      duration_in_months: intro.coupon.duration_in_months ?? null,
      redeem_by_bucket: Math.floor(redeemBy / 3600),
      max_redemptions: 1,
    }));
    const coupon = await withStripe(() => stripe.coupons.create({
      ...couponParams,
      metadata: { membership_id: String(membership.id), plan_id: input.planId, interval: input.interval, kind: "membership_intro" },
    }, {
      stripeAccount: account,
      idempotencyKey: `mcoup-${membership.id}-${couponHash}`,
    }));
    couponId = coupon.id;
  }
  const session = await withStripe<Stripe.Checkout.Session>(() => createBrandedCheckout(
    (extra) => stripe.checkout.sessions.create({
      mode: "subscription",
      customer: stripeCustomerId,
      client_reference_id: String(membership.id),
      line_items: [{ price: priced.priceId, quantity: 1 }],
      metadata: meta,
      subscription_data: { metadata: meta, description: `${plan.name} membership` },
      custom_text: { submit: { message: renewalTerms(String(plan.name), cents, input.interval, minMonths, early, introSnap).slice(0, 1200) } },
      success_url: success,
      cancel_url: back,
      // Stripe rejects a session that also lets the customer type a promotion code.
      ...(couponId ? { discounts: [{ coupon: couponId }] } : {}),
      ...(extra.branding_settings ? { branding_settings: extra.branding_settings } : {}),
    } as Stripe.Checkout.SessionCreateParams, {
      stripeAccount: account,
      idempotencyKey: extra.idempotencyKey,
      ...(extra.apiVersion ? { apiVersion: extra.apiVersion } : {}),
    }),
    brand,
    `mchk-${membership.id}-${await shortSha256(JSON.stringify({
      priceId: priced.priceId,
      hour,
      returnUrl: input.returnUrl,
      couponId,
      interval: input.interval,
      introPrice: intro.introPriceCents,
      introMonths: intro.introMonths,
      minMonths,
    }))}`,
  ));
  if (!session.url) throw new HttpError(502, "Stripe did not return a checkout link.");
  const { error: saveErr } = await db.from("memberships").update({
    stripe_customer_id: stripeCustomerId,
    stripe_checkout_session_id: session.id,
    price_cents: cents,
    intro_price_cents: intro.active ? intro.introPriceCents : null,
    intro_months: intro.active ? intro.introMonths : null,
    intro_ends_at: intro.active ? introEndsAt(now, input.interval, intro.introMonths) : null,
    ...(termEnds ? { minimum_term_ends_at: termEnds, early_cancel_mode: earlyMode, early_cancel_flat_cents: earlyFlat && earlyFlat > 0 ? earlyFlat : null } : { early_cancel_mode: "none", early_cancel_flat_cents: null }),
  }).eq("id", membership.id);
  if (saveErr) throw saveErr;

  if (input.sendEmail && String(customer.email ?? "").trim()) {
    const brand = String(biz.name || "Your contractor");
    const terms = renewalTerms(String(plan.name), cents, input.interval, minMonths, early, introSnap);
    try {
      await sendEmail({
        to: String(customer.email),
        replyTo: String(biz.email || "") || undefined,
        fromName: brand,
        subject: `Join the ${plan.name} membership`,
        text: `Hi ${String(customer.name || "there").split(" ")[0]},\n\n${terms}\n\nSign up and enter your card: ${session.url}${minMonths > 0 ? "" : "\n\nYou can cancel online anytime after you join."}\n\n${brand}`,
        html: emailHtml({
          brand,
          style: getStyle(biz.email_templates),
          heading: `Join ${plan.name}`,
          paragraphs: [`Hi ${String(customer.name || "there").split(" ")[0]},`, terms],
          button: { label: "Sign up", url: session.url },
          fine: minMonths > 0
            ? "Automatic renewal. After the minimum term you can cancel online from your customer portal."
            : "Automatic renewal. You can cancel online from your customer portal after you join.",
        }),
      });
    } catch (e) {
      console.error("membership signup email", e);
    }
  }
  return { url: session.url, membershipId: String(membership.id), intro_price_cents: intro.active ? intro.introPriceCents : null, intro_months: intro.active ? intro.introMonths : null, intro_ends_at: intro.active ? introEndsAt(now, input.interval, intro.introMonths) : null };
}

async function portalConfiguration(stripe: Stripe, db: Db, ownerId: string, account: string, existing: string | null, businessName: string): Promise<string> {
  if (existing) {
    try {
      const cfg = await stripe.billingPortal.configurations.retrieve(existing, { stripeAccount: account });
      if (cfg.active) return existing;
    } catch {
      /* create a new configuration */
    }
  }
  const cfg = await stripe.billingPortal.configurations.create(
    {
      business_profile: { headline: `${businessName} membership`.slice(0, 60) },
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        subscription_cancel: { enabled: true, mode: "at_period_end", proration_behavior: "none" },
      },
    },
    { stripeAccount: account },
  );
  await db.from("business").update({ membership_portal_config_id: cfg.id }).eq("owner_id", ownerId);
  return cfg.id;
}

export async function membershipCardUrl(stripe: Stripe, db: Db, ownerId: string, customerId: string, returnUrl: string): Promise<string> {
  const biz = await businessFor(db, ownerId);
  const account = requireConnected(biz);
  const { data: membership, error } = await db.from("memberships").select("*").eq("customer_id", customerId).in("status", ["active", "past_due", "incomplete"]).maybeSingle();
  if (error) throw error;
  if (!membership?.stripe_customer_id) throw new HttpError(400, "There is no card on file yet. Join a membership first.");
  const config = await withStripe(() => portalConfiguration(stripe, db, ownerId, account, String(biz.membership_portal_config_id ?? "") || null, String(biz.name || "Membership")));
  const session = await withStripe<Stripe.BillingPortal.Session>(() => stripe.billingPortal.sessions.create(
    {
      customer: String(membership.stripe_customer_id),
      return_url: returnUrl,
      configuration: config,
      flow_data: { type: "payment_method_update" },
    },
    { stripeAccount: account },
  ));
  return session.url;
}

/** Void an unpaid renewal so a past-due membership is not charged again after the customer cancels. */
async function voidOpenSubscriptionInvoices(stripe: Stripe, account: string, subscriptionId: string): Promise<void> {
  const list = await stripe.invoices.list({ subscription: subscriptionId, status: "open", limit: 10 }, { stripeAccount: account });
  for (const inv of list.data) {
    try {
      await stripe.invoices.voidInvoice(inv.id, {}, { stripeAccount: account });
    } catch (e) {
      console.error("void membership invoice", inv.id, e);
    }
  }
}

/**
 * The first writer to move a membership to canceled sends the one notice.
 * customer.subscription.deleted and an in-app End now can land together.
 */
async function claimMembershipCanceled(db: Db, membershipId: string, now: string): Promise<boolean> {
  const { data, error } = await db.from("memberships").update({
    status: "canceled",
    cancel_at_period_end: false,
    canceled_at: now,
  }).eq("id", membershipId).neq("status", "canceled").select("id");
  if (error) throw error;
  return Boolean(data && data.length);
}

async function notifyMembershipCanceled(db: Db, ownerId: string, customerId: string, planId: string) {
  const [{ data: customer }, { data: plan }] = await Promise.all([
    db.from("customers").select("name").eq("id", customerId).maybeSingle(),
    db.from("membership_plans").select("name").eq("id", planId).maybeSingle(),
  ]);
  await notifyAccount(db, ownerId, {
    title: "Membership canceled",
    body: `${customer?.name ?? "A customer"}'s ${plan?.name ?? "membership"} membership is canceled.`,
    link: "/memberships",
  });
}

/**
 * Staff cancel: an active membership stops at period end, unless immediate is set (a full refund, or End now).
 * A failed renewal stops now so Stripe does not keep retrying the card.
 * immediate deletes the subscription with no proration and no new invoice. The first writer claims the canceled row.
 * Customer cancel (atPeriodEnd): active and past-due memberships stop at period end, and an open renewal invoice is voided.
 */
export async function cancelCustomerMembership(
  stripe: Stripe,
  db: Db,
  ownerId: string,
  membershipId: string,
  opts?: { immediate?: boolean; requireScheduled?: boolean; atPeriodEnd?: boolean; skipMinimumTerm?: boolean },
): Promise<{ status: string; cancel_at_period_end: boolean; current_period_end: string | null }> {
  const biz = await businessFor(db, ownerId);
  const account = String(biz.stripe_account_id ?? "");
  const { data: membership, error } = await db.from("memberships").select("*").eq("id", membershipId).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!membership) throw new HttpError(404, "Membership not found");
  if (membership.status === "canceled") {
    return { status: "canceled", cancel_at_period_end: false, current_period_end: membership.current_period_end ?? null };
  }
  if (opts?.requireScheduled && membership.cancel_at_period_end !== true) {
    throw new HttpError(400, "This membership is still set to renew. Cancel it first, or refund the full payment and cancel.");
  }
  // Customer self-cancel only. Staff cancel and End now do not pass atPeriodEnd.
  // skipMinimumTerm is set only after an early-cancel fee has already been charged.
  if (opts?.atPeriodEnd === true && opts.skipMinimumTerm !== true) {
    const ends = typeof membership.minimum_term_ends_at === "string" ? membership.minimum_term_ends_at : null;
    if (minimumTermStillOpen(ends)) {
      const { data: termPlan } = await db.from("membership_plans").select("minimum_months").eq("id", membership.plan_id).maybeSingle();
      throw new HttpError(409, minimumTermMessage(ends as string, Number(termPlan?.minimum_months) || null));
    }
  }
  // Customer cancel follows the plan terms, including a past-due plan. End now and a full refund stay immediate.
  const customerPeriodEnd = opts?.atPeriodEnd === true && opts?.immediate !== true && (membership.status === "active" || membership.status === "past_due");
  const immediate = customerPeriodEnd ? false : (opts?.immediate === true || membership.status !== "active");
  if (membership.stripe_subscription_id && account) {
    await withStripe(async () => {
      const subId = String(membership.stripe_subscription_id);
      if (immediate) {
        await stripe.subscriptions.cancel(subId, { prorate: false, invoice_now: false }, { stripeAccount: account });
        return;
      }
      if (opts?.atPeriodEnd === true && membership.status === "past_due") await voidOpenSubscriptionInvoices(stripe, account, subId);
      await stripe.subscriptions.update(subId, { cancel_at_period_end: true }, { stripeAccount: account });
    });
  }
  const now = new Date().toISOString();
  if (!immediate) {
    const { error: updErr } = await db.from("memberships").update({ cancel_at_period_end: true }).eq("id", membership.id);
    if (updErr) throw updErr;
    return {
      status: String(membership.status),
      cancel_at_period_end: true,
      current_period_end: (membership.current_period_end as string | null) ?? null,
    };
  }
  const claimed = await claimMembershipCanceled(db, String(membership.id), membership.canceled_at ?? now);
  if (claimed && membership.service_plan_id) {
    await db.from("service_plans").update({ status: "canceled" }).eq("id", membership.service_plan_id).eq("owner_id", ownerId);
  }
  if (claimed) {
    try {
      await notifyMembershipCanceled(db, ownerId, String(membership.customer_id), String(membership.plan_id));
    } catch (e) {
      console.error("membership canceled notice", e);
    }
  }
  return {
    status: "canceled",
    cancel_at_period_end: false,
    current_period_end: (membership.current_period_end as string | null) ?? null,
  };
}

export interface MembershipRefundResult {
  amount_cents: number;
  refunded_cents: number;
  refund_cents: number;
  fully_refunded: boolean;
  status: string;
  cancel_at_period_end: boolean;
  current_period_end: string | null;
  cancel_error: string | null;
}

interface SavedPayment {
  owner_id: string;
  membership_id: string;
  customer_id: string;
  amount_cents: number;
  refunded_cents: number;
  stripe_invoice_id: string | null;
  stripe_charge_id: string | null;
  stripe_payment_intent_id: string | null;
  stripe_refund_id: string | null;
  paid_at: string;
  kind?: "renewal" | "early_cancel";
}

function missingRelation(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  const code = err?.code ?? "";
  const msg = err?.message ?? (e instanceof Error ? e.message : "");
  return code === "42P01" || code === "PGRST205" || (/membership_payments/.test(msg) && /does not exist|schema cache/i.test(msg));
}

/** Insert or update one membership charge. A later refund never lowers refunded_cents. */
async function upsertMembershipPayment(db: Db, row: SavedPayment, attempt = 0): Promise<void> {
  const select = "id,amount_cents,refunded_cents,stripe_invoice_id,stripe_charge_id,stripe_payment_intent_id,stripe_refund_id";
  let existing: Record<string, unknown> | null = null;
  if (row.stripe_charge_id) {
    const found = await db.from("membership_payments").select(select).eq("stripe_charge_id", row.stripe_charge_id).maybeSingle();
    if (found.error) throw found.error;
    existing = (found.data as Record<string, unknown> | null) ?? null;
  }
  if (!existing && row.stripe_invoice_id) {
    const found = await db.from("membership_payments").select(select).eq("stripe_invoice_id", row.stripe_invoice_id).maybeSingle();
    if (found.error) throw found.error;
    existing = (found.data as Record<string, unknown> | null) ?? null;
  }
  const priorRefunded = typeof existing?.refunded_cents === "number" ? existing.refunded_cents : 0;
  const priorAmount = typeof existing?.amount_cents === "number" ? existing.amount_cents : 0;
  let amount = row.amount_cents > 0 ? row.amount_cents : priorAmount;
  const refunded = Math.max(0, row.refunded_cents, priorRefunded);
  if (amount < refunded) amount = refunded;
  if (amount < 1) return;
  const keep = (next: string | null, key: string) => next || (typeof existing?.[key] === "string" ? existing[key] as string : null);
  const patch = {
    amount_cents: amount,
    refunded_cents: Math.min(amount, refunded),
    stripe_invoice_id: keep(row.stripe_invoice_id, "stripe_invoice_id"),
    stripe_charge_id: keep(row.stripe_charge_id, "stripe_charge_id"),
    stripe_payment_intent_id: keep(row.stripe_payment_intent_id, "stripe_payment_intent_id"),
    stripe_refund_id: keep(row.stripe_refund_id, "stripe_refund_id"),
    paid_at: row.paid_at,
  };
  if (existing?.id) {
    const { error } = await db.from("membership_payments").update(patch).eq("id", existing.id);
    if (error) throw error;
    return;
  }
  const { error } = await db.from("membership_payments").insert({ ...patch, owner_id: row.owner_id, membership_id: row.membership_id, customer_id: row.customer_id, kind: row.kind ?? "renewal" });
  if (error) {
    if ((error as { code?: string }).code === "23505" && attempt < 1) return upsertMembershipPayment(db, row, attempt + 1);
    throw error;
  }
}

const CARD_UPDATE_MESSAGE = "The card on file could not be charged. Update the card on this page, then try again. The membership was not canceled.";

function quoteForMembership(membership: Row, now = new Date()): EarlyCancelQuote {
  return earlyCancelQuote({
    mode: membership.early_cancel_mode,
    flatCents: typeof membership.early_cancel_flat_cents === "number" ? membership.early_cancel_flat_cents : null,
    monthlyPriceCents: typeof membership.price_cents === "number" ? membership.price_cents : null,
    minimumTermEndsAt: typeof membership.minimum_term_ends_at === "string" ? membership.minimum_term_ends_at : null,
    introPriceCents: typeof membership.intro_price_cents === "number" ? membership.intro_price_cents : null,
    introEndsAt: typeof membership.intro_ends_at === "string" ? membership.intro_ends_at : null,
    now,
  });
}

async function paymentMethodOnFile(stripe: Stripe, account: string, customerId: string, subscriptionId: string): Promise<string | null> {
  if (subscriptionId) {
    const sub = await stripe.subscriptions.retrieve(subscriptionId, { stripeAccount: account });
    const onSub = typeof sub.default_payment_method === "string" ? sub.default_payment_method : sub.default_payment_method?.id;
    if (onSub) return onSub;
  }
  const customer = await stripe.customers.retrieve(customerId, { stripeAccount: account });
  if (!customer.deleted) {
    const def = customer.invoice_settings?.default_payment_method;
    const onCustomer = typeof def === "string" ? def : def?.id;
    if (onCustomer) return onCustomer;
  }
  const methods = await stripe.paymentMethods.list({ customer: customerId, type: "card", limit: 1 }, { stripeAccount: account });
  return methods.data[0]?.id ?? null;
}

/**
 * Off-session charge on the contractor's connected account. No application fee.
 * The subscription is canceled only after this returns.
 */
export async function chargeEarlyCancelFee(
  stripe: Stripe,
  db: Db,
  ownerId: string,
  membershipId: string,
  actorName: string,
): Promise<{ cents: number }> {
  const biz = await businessFor(db, ownerId);
  const account = requireConnected(biz);
  const { data: membership, error } = await db.from("memberships").select("*").eq("id", membershipId).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!membership) throw new HttpError(404, "Membership not found");
  const quote = quoteForMembership(membership as Row);
  if (quote.state !== "fee") throw new HttpError(400, "This membership has no early-cancellation fee.");
  const customerId = String(membership.stripe_customer_id ?? "");
  const subId = String(membership.stripe_subscription_id ?? "");
  if (!customerId) throw new HttpError(400, CARD_UPDATE_MESSAGE);

  const already = await db.from("membership_payments").select("id,amount_cents,refunded_cents,paid_at").eq("membership_id", membershipId).eq("kind", "early_cancel").order("paid_at", { ascending: false }).limit(1).maybeSingle();
  if (!already.error && already.data && already.data.refunded_cents < already.data.amount_cents && already.data.amount_cents === quote.cents) {
    const paidAt = new Date(String(already.data.paid_at)).getTime();
    if (Number.isFinite(paidAt) && Date.now() - paidAt < 24 * 60 * 60 * 1000) return { cents: quote.cents };
  }

  const method = await withStripe(() => paymentMethodOnFile(stripe, account, customerId, subId));
  if (!method) throw new HttpError(402, CARD_UPDATE_MESSAGE);
  let intent: Stripe.PaymentIntent;
  try {
    intent = await withStripe(() => stripe.paymentIntents.create({
      amount: quote.cents,
      currency: "usd",
      customer: customerId,
      payment_method: method,
      off_session: true,
      confirm: true,
      description: "Early-cancellation fee",
      metadata: { kind: "membership_early_cancel", membership_id: membershipId, owner_id: ownerId },
    }, {
      stripeAccount: account,
      idempotencyKey: `ecancel-${membershipId}-${method}-${quote.cents}`,
    }));
  } catch (e) {
    console.error("early-cancel fee", e);
    throw new HttpError(402, CARD_UPDATE_MESSAGE);
  }
  if (intent.status !== "succeeded") throw new HttpError(402, CARD_UPDATE_MESSAGE);
  const chargeId = typeof intent.latest_charge === "string" ? intent.latest_charge : intent.latest_charge?.id ?? null;
  try {
    await upsertMembershipPayment(db, {
      owner_id: ownerId,
      membership_id: membershipId,
      customer_id: String(membership.customer_id),
      amount_cents: quote.cents,
      refunded_cents: 0,
      stripe_invoice_id: null,
      stripe_charge_id: chargeId,
      stripe_payment_intent_id: intent.id,
      stripe_refund_id: null,
      paid_at: new Date().toISOString(),
      kind: "early_cancel",
    });
  } catch (e) {
    console.error("early-cancel fee record", e);
    throw new HttpError(500, "The card was charged, but Dispatch could not save the fee. Do not cancel again. Refresh and check the payment list.");
  }
  const { data: customer } = await db.from("customers").select("name,email,portal_token").eq("id", membership.customer_id).maybeSingle();
  const who = String(customer?.name ?? "A member");
  try {
    await db.from("activity_log").insert({
      owner_id: ownerId,
      actor_name: actorName || "Customer",
      kind: "change",
      action: "charge",
      entity: "memberships",
      detail: `Early-cancel fee ${dollars(quote.cents)} for ${who}`.slice(0, 300),
    });
  } catch (e) {
    console.error("early-cancel fee log", e);
  }
  try {
    await notifyAccount(db, ownerId, {
      title: "Early-cancellation fee charged",
      body: `${who} was charged ${dollars(quote.cents)} to cancel during the minimum term.`,
      link: "/memberships",
    });
  } catch (e) {
    console.error("early-cancel fee notice", e);
  }
  try {
    await sendEarlyCancelReceipt(db, membership as Row, biz, customer as Row | null, quote.cents);
  } catch (e) {
    console.error("early-cancel fee email", e);
  }
  return { cents: quote.cents };
}

async function sendEarlyCancelReceipt(db: Db, membership: Row, biz: Row, customer: Row | null, amountCents: number) {
  const to = String(customer?.email ?? "").trim();
  if (!to) return;
  const brand = String(biz.name || "Your contractor");
  const first = String(customer?.name ?? "").split(" ")[0] || "there";
  const amt = dollars(amountCents);
  const { data: plan } = await db.from("membership_plans").select("name").eq("id", membership.plan_id).maybeSingle();
  const planName = String(plan?.name ?? "Membership");
  await sendEmail({
    to,
    replyTo: String(biz.email || "") || undefined,
    fromName: brand,
    subject: `Receipt for your ${planName} early-cancellation fee`,
    text: `Hi ${first}, we charged ${amt} to the card on file as the early-cancellation fee for ${planName}.\n\n${brand}`,
    html: emailHtml({
      brand,
      style: getStyle(biz.email_templates),
      heading: "Early-cancellation fee",
      paragraphs: [`Hi ${first}, we charged the card on file for the early-cancellation fee on ${planName}.`],
      rows: [{ label: "Amount paid", value: amt }, { label: "Plan", value: planName }, { label: "Date", value: longDate(new Date().toISOString()) }],
      fine: biz.phone ? `Questions? Call ${biz.phone} or reply to this email.` : "Questions? Reply to this email.",
    }),
  });
}

/**
 * Refund the latest paid membership invoice on the contractor's connected account.
 * stripeAccount is the Stripe-Account header. Direct charges are refunded from that account.
 * Pass amountCents for a partial refund. Omit it for the full amount still left.
 * A full refund plus cancel deletes the subscription now. A partial refund stops renewal at period end.
 */
async function refundRecordedCharge(
  stripe: Stripe,
  db: Db,
  ownerId: string,
  membership: Row,
  account: string,
  row: { amount_cents: number; refunded_cents: number; stripe_charge_id: string | null; stripe_payment_intent_id: string | null; paid_at: string },
  input: { amountCents: number | null; cancel: boolean },
): Promise<MembershipRefundResult> {
  let chargeId = row.stripe_charge_id;
  let paymentIntentId = row.stripe_payment_intent_id;
  if (!chargeId && paymentIntentId) {
    const pi = await withStripe(() => stripe.paymentIntents.retrieve(paymentIntentId as string, { stripeAccount: account }));
    chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge?.id ?? null;
    paymentIntentId = pi.id;
  }
  if (!chargeId && !paymentIntentId) throw new HttpError(400, "This fee has no card charge to refund.");
  const charge = chargeId ? await withStripe(() => stripe.charges.retrieve(chargeId as string, { stripeAccount: account })) : null;
  if (charge && charge.status !== "succeeded") throw new HttpError(400, "That charge has not settled, so it cannot be refunded yet.");
  const chargeCents = charge?.amount ?? row.amount_cents;
  const already = charge?.amount_refunded ?? row.refunded_cents;
  let decided: { cents: number; full: boolean };
  try {
    decided = refundRequestCents({ chargeCents, alreadyRefundedCents: already, requestedCents: input.amountCents });
  } catch (e) {
    if (e instanceof RefundAmountError) throw new HttpError(400, e.message);
    throw e;
  }
  const refund = await withStripe(() => stripe.refunds.create({
    ...(charge ? { charge: charge.id } : { payment_intent: paymentIntentId as string }),
    amount: decided.cents,
    reason: "requested_by_customer",
    metadata: { kind: "membership_early_cancel", membership_id: String(membership.id), owner_id: ownerId },
  }, {
    stripeAccount: account,
    idempotencyKey: `mref-${membership.id}-${charge?.id || paymentIntentId}-${already}-${decided.cents}`,
  }));
  if (refund.status === "failed") throw new HttpError(400, "Stripe could not refund that charge. Check the balance on your Stripe account.");
  const refundedCents = Math.min(chargeCents, already + (refund.amount ?? decided.cents));
  await upsertMembershipPayment(db, {
    owner_id: ownerId,
    membership_id: String(membership.id),
    customer_id: String(membership.customer_id),
    amount_cents: chargeCents,
    refunded_cents: refundedCents,
    stripe_invoice_id: null,
    stripe_charge_id: charge?.id ?? chargeId,
    stripe_payment_intent_id: paymentIntentId,
    stripe_refund_id: refund.id,
    paid_at: row.paid_at,
    kind: "early_cancel",
  });
  let cancelResult: { status: string; cancel_at_period_end: boolean; current_period_end: string | null } | null = null;
  let cancelError: string | null = null;
  if (input.cancel) {
    try {
      const immediate = endsMembershipNow({ status: String(membership.status), cancel: true, fullRefund: decided.full });
      cancelResult = await cancelCustomerMembership(stripe, db, ownerId, String(membership.id), { immediate });
    } catch (e) {
      console.error("membership refund cancel", e);
      cancelError = e instanceof HttpError ? e.message : "The refund went through, but the membership could not be canceled.";
    }
  }
  return {
    amount_cents: chargeCents,
    refunded_cents: refundedCents,
    refund_cents: refund.amount ?? decided.cents,
    fully_refunded: refundedCents >= chargeCents,
    status: cancelResult?.status ?? String(membership.status),
    cancel_at_period_end: cancelResult ? cancelResult.cancel_at_period_end : membership.cancel_at_period_end === true,
    current_period_end: cancelResult?.current_period_end ?? ((membership.current_period_end as string | null) ?? null),
    cancel_error: cancelError,
  };
}

export async function refundCustomerMembership(
  stripe: Stripe,
  db: Db,
  ownerId: string,
  membershipId: string,
  input: { amountCents: number | null; cancel: boolean },
): Promise<MembershipRefundResult> {
  const biz = await businessFor(db, ownerId);
  const account = String(biz.stripe_account_id ?? "");
  if (!account) throw new HttpError(400, "Connect Stripe in Integrations before refunding a membership. The refund comes out of your Stripe balance.");
  const { data: membership, error } = await db.from("memberships").select("*").eq("id", membershipId).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  if (!membership) throw new HttpError(404, "Membership not found");
  const latestFee = await db.from("membership_payments").select("id,amount_cents,refunded_cents,stripe_charge_id,stripe_payment_intent_id,kind,paid_at").eq("membership_id", membershipId).eq("kind", "early_cancel").order("paid_at", { ascending: false }).limit(1).maybeSingle();
  if (!latestFee.error && latestFee.data && latestFee.data.kind === "early_cancel" && latestFee.data.refunded_cents < latestFee.data.amount_cents && (latestFee.data.stripe_charge_id || latestFee.data.stripe_payment_intent_id)) {
    const newerRenewal = await db.from("membership_payments").select("paid_at").eq("membership_id", membershipId).eq("kind", "renewal").gt("paid_at", latestFee.data.paid_at).limit(1).maybeSingle();
    if (!newerRenewal.data) {
      return refundRecordedCharge(stripe, db, ownerId, membership as Row, account, latestFee.data, input);
    }
  }
  const subId = String(membership.stripe_subscription_id ?? "");
  if (!subId) throw new HttpError(400, "This membership has no Stripe subscription yet, so there is no charge to refund.");

  const listed = await withStripe(() => stripe.invoices.list({ subscription: subId, status: "paid", limit: 1 }, { stripeAccount: account }));
  const invoice = listed.data[0];
  if (!invoice) throw new HttpError(400, "There is no paid membership invoice to refund.");
  const refs = invoicePaymentRefs(invoice as unknown as Record<string, unknown>);
  let chargeId = refs.chargeId;
  let paymentIntentId = refs.paymentIntentId;
  if (!chargeId && paymentIntentId) {
    const pi = await withStripe(() => stripe.paymentIntents.retrieve(paymentIntentId as string, { stripeAccount: account }));
    chargeId = typeof pi.latest_charge === "string" ? pi.latest_charge : pi.latest_charge?.id ?? null;
    paymentIntentId = pi.id;
  }
  if (!chargeId && !paymentIntentId) throw new HttpError(400, "This invoice has no card charge to refund.");

  const charge = chargeId
    ? await withStripe(() => stripe.charges.retrieve(chargeId as string, { stripeAccount: account }))
    : null;
  if (charge && charge.status !== "succeeded") throw new HttpError(400, "That charge has not settled, so it cannot be refunded yet.");
  const chargeCents = charge?.amount ?? invoice.amount_paid ?? 0;
  const already = charge?.amount_refunded ?? 0;
  let decided: { cents: number; full: boolean };
  try {
    decided = refundRequestCents({ chargeCents, alreadyRefundedCents: already, requestedCents: input.amountCents });
  } catch (e) {
    if (e instanceof RefundAmountError) throw new HttpError(400, e.message);
    throw e;
  }
  const refund = await withStripe(() => stripe.refunds.create({
    ...(charge ? { charge: charge.id } : { payment_intent: paymentIntentId as string }),
    amount: decided.cents,
    reason: "requested_by_customer",
    metadata: { kind: "membership", membership_id: String(membership.id), owner_id: ownerId },
  }, {
    stripeAccount: account,
    idempotencyKey: `mref-${membership.id}-${charge?.id || paymentIntentId}-${already}-${decided.cents}`,
  }));
  if (refund.status === "failed") throw new HttpError(400, "Stripe could not refund that charge. Check the balance on your Stripe account.");

  const refundedCents = Math.min(chargeCents, already + (refund.amount ?? decided.cents));
  const paidUnix = charge?.created || refs.paidAtUnix || Math.floor(Date.now() / 1000);
  try {
    await upsertMembershipPayment(db, {
      owner_id: ownerId,
      membership_id: String(membership.id),
      customer_id: String(membership.customer_id),
      amount_cents: chargeCents,
      refunded_cents: refundedCents,
      stripe_invoice_id: invoice.id,
      stripe_charge_id: charge?.id ?? null,
      stripe_payment_intent_id: paymentIntentId,
      stripe_refund_id: refund.id,
      paid_at: new Date(paidUnix * 1000).toISOString(),
    });
  } catch (e) {
    console.error("membership refund record", e);
    const saved = missingRelation(e)
      ? "Run the latest database update, then refresh this page."
      : "Refresh this page. If the refund is still missing, it will show when Stripe confirms it.";
    throw new HttpError(500, `The refund went through on Stripe, but Dispatch could not save it. ${saved}`);
  }

  let cancelResult: { status: string; cancel_at_period_end: boolean; current_period_end: string | null } | null = null;
  let cancelError: string | null = null;
  if (input.cancel) {
    try {
      const immediate = endsMembershipNow({ status: String(membership.status), cancel: true, fullRefund: decided.full });
      cancelResult = await cancelCustomerMembership(stripe, db, ownerId, membershipId, { immediate });
    } catch (e) {
      console.error("membership refund cancel", e);
      cancelError = e instanceof HttpError ? e.message : "The refund went through, but the membership could not be canceled.";
    }
  }
  return {
    amount_cents: chargeCents,
    refunded_cents: refundedCents,
    refund_cents: refund.amount ?? decided.cents,
    fully_refunded: refundedCents >= chargeCents,
    status: cancelResult?.status ?? String(membership.status),
    cancel_at_period_end: cancelResult ? cancelResult.cancel_at_period_end : membership.cancel_at_period_end === true,
    current_period_end: cancelResult?.current_period_end ?? ((membership.current_period_end as string | null) ?? null),
    cancel_error: cancelError,
  };
}

async function findMembership(db: Db, sub: Stripe.Subscription, checkoutSessionId?: string): Promise<Row | null> {
  const metaId = sub.metadata?.membership_id;
  if (metaId) {
    const { data, error } = await db.from("memberships").select("*").eq("id", metaId).maybeSingle();
    if (error) throw error;
    if (data) return data as Row;
  }
  const { data, error } = await db.from("memberships").select("*").eq("stripe_subscription_id", sub.id).maybeSingle();
  if (error) throw error;
  if (data) return data as Row;
  if (checkoutSessionId) {
    const bySession = await db.from("memberships").select("*").eq("stripe_checkout_session_id", checkoutSessionId).maybeSingle();
    if (bySession.error) throw bySession.error;
    if (bySession.data) return bySession.data as Row;
  }
  return null;
}

async function sendAck(db: Db, biz: Row, customer: Row, planName: string, priceCents: number, interval: MemberInterval, periodEnd: string | null, minimumMonths?: number | null, early?: { mode?: unknown; flatCents?: number | null }, intro?: { priceCents?: number | null; months?: number | null } | null) {
  const to = String(customer.email ?? "").trim();
  if (!to) return;
  const brand = String(biz.name || "Your contractor");
  const first = String(customer.name ?? "").split(" ")[0] || "there";
  const token = String(customer.portal_token ?? "");
  const portal = token ? `${appUrl()}/portal.html?t=${encodeURIComponent(token)}` : "";
  const manage = customerManageUrl(PUBLIC_SITE_URL, appUrl(), { lead_key: biz.lead_key as string | null, portal_slug: biz.portal_slug as string | null });
  const again = managePlanAgainSentence(manage);
  const terms = renewalTerms(planName, priceCents, interval, minimumMonths, early, intro);
  const renews = periodEnd ? `Your next renewal date is ${longDate(periodEnd)}.` : "";
  const introOn = typeof intro?.priceCents === "number" && intro.priceCents > 0 && intro.priceCents < priceCents;
  const renewsValue = introOn
    ? interval === "year"
      ? `${dollars(intro!.priceCents!)} first year, then ${dollars(priceCents)} / year`
      : `${dollars(intro!.priceCents!)} / month for ${intro?.months ?? 12} months, then ${dollars(priceCents)} / month`
    : `${dollars(priceCents)} / ${interval === "year" ? "year" : "month"}`;
  await sendEmail({
    to,
    replyTo: String(biz.email || "") || undefined,
    fromName: brand,
    subject: `Your ${planName} membership`,
    text: `Hi ${first},\n\nYou're signed up. ${terms}\n\n${renews}\n\nCancel online anytime${portal ? `: ${portal}` : " from your customer portal"}.\n\n${again}\n\n${brand}${biz.phone ? `\n${biz.phone}` : ""}`,
    html: emailHtml({
      brand,
      style: getStyle(biz.email_templates),
      heading: `You're a ${planName} member`,
      paragraphs: [`Hi ${first}, you're signed up.`, terms, renews, again].filter(Boolean),
      rows: [
        { label: "Plan", value: planName },
        { label: "Renews", value: renewsValue },
        ...(periodEnd ? [{ label: "Next renewal", value: longDate(periodEnd) }] : []),
        { label: "Cancel", value: "Online, from your customer portal. No need to call." },
      ],
      button: portal ? { label: "Manage or cancel", url: portal } : manage ? { label: "Manage my plan", url: manage } : undefined,
      fine: biz.phone ? `Questions? Call ${biz.phone} or reply to this email.` : "Questions? Reply to this email.",
    }),
  });
}

async function ensureIncludedVisits(db: Db, membership: Row, plan: Row) {
  if (membership.service_plan_id || plan.include_visits !== true) return;
  const months = Number(plan.visit_interval_months);
  const title = String(plan.visit_title || plan.name || "").trim();
  if (!months || !title) return;
  const { data: sp, error } = await db.from("service_plans").insert({
    owner_id: membership.owner_id,
    customer_id: membership.customer_id,
    name: String(plan.name),
    visit_title: title,
    price_cents: Number(plan.visit_price_cents) || 0,
    interval_months: months,
    next_visit: addMonthsYmd(months),
    status: "active",
    notes: "Included with membership",
  }).select("id").single();
  if (error) throw error;
  await db.from("memberships").update({ service_plan_id: sp.id }).eq("id", membership.id).is("service_plan_id", null);
}

/**
 * One unscheduled job per membership year when the plan names a job type.
 * The unique (membership_id, year_start) row is claimed first, so a webhook retry does not create a second job.
 * Service plans from include_visits are unchanged.
 */
async function ensureYearlyVisitJob(db: Db, membership: Row, plan: Row) {
  const typeId = typeof plan.visit_job_type_id === "string" ? plan.visit_job_type_id : "";
  if (!typeId) return;
  const createdAt = String(membership.created_at ?? new Date().toISOString());
  const yearStart = membershipYearStart(createdAt);
  const { data: existing, error: readErr } = await db.from("membership_visits").select("id,job_id").eq("membership_id", membership.id).eq("year_start", yearStart).maybeSingle();
  if (readErr) {
    if (/membership_visits|schema cache|does not exist/i.test(readErr.message ?? "")) return;
    throw readErr;
  }
  if (existing?.job_id) return;
  let visitId = existing?.id as string | undefined;
  if (!visitId) {
    const claim = await db.from("membership_visits").insert({
      owner_id: membership.owner_id,
      membership_id: membership.id,
      year_start: yearStart,
    }).select("id").single();
    if (claim.error) {
      if ((claim.error as { code?: string }).code === "23505") return;
      throw claim.error;
    }
    visitId = claim.data.id as string;
  }
  const { data: type, error: typeErr } = await db.from("job_types").select("id,name").eq("id", typeId).eq("owner_id", membership.owner_id).maybeSingle();
  if (typeErr || !type) return;
  const { data: customer } = await db.from("customers").select("address").eq("id", membership.customer_id).maybeSingle();
  const { data: job, error: jobErr } = await db.from("jobs").insert({
    owner_id: membership.owner_id,
    customer_id: membership.customer_id,
    job_type_id: type.id,
    title: String(type.name || "Care Plan - Yearly Visit"),
    description: "Included yearly visit. Not scheduled yet.",
    address: String(customer?.address ?? ""),
    status: "scheduled",
    unscheduled: true,
    start_at: null,
    end_at: null,
    assigned_to: "",
  }).select("id").single();
  if (jobErr) throw jobErr;
  const saved = await db.from("membership_visits").update({ job_id: job.id }).eq("id", visitId).is("job_id", null).select("id");
  if (saved.error) throw saved.error;
  if (!saved.data?.length) await db.from("jobs").delete().eq("id", job.id);
}

async function applySubscription(
  stripe: Stripe,
  db: Db,
  account: string,
  sub: Stripe.Subscription,
  opts?: { checkoutSessionId?: string; forcePastDue?: boolean; deleted?: boolean },
) {
  const membership = await findMembership(db, sub, opts?.checkoutSessionId);
  if (!membership) return;
  const { data: biz, error: bizErr } = await db.from("business").select("owner_id,name,phone,email,email_templates,stripe_account_id,lead_key,portal_slug").eq("owner_id", membership.owner_id).maybeSingle();
  if (bizErr) throw bizErr;
  if (!biz?.stripe_account_id || biz.stripe_account_id !== account) return;

  const item = sub.items?.data?.[0];
  const interval: MemberInterval = item?.price?.recurring?.interval === "year" ? "year" : item?.price?.recurring?.interval === "month" ? "month" : (membership.interval === "year" ? "year" : "month");
  const priceCents = typeof item?.price?.unit_amount === "number" ? item.price.unit_amount : Number(membership.price_cents);
  let status = membershipStatus(sub.status);
  if (opts?.deleted) status = "canceled";
  else if (opts?.forcePastDue && status === "active") status = "past_due";
  const periodEnd = periodEndIso(sub);
  const stripeCustomer = subscriptionIdOf(sub.customer);
  const was = String(membership.status);
  const wasCancel = membership.cancel_at_period_end === true;
  const now = new Date().toISOString();
  const justCanceled = status === "canceled" && was !== "canceled"
    ? await claimMembershipCanceled(db, String(membership.id), (membership.canceled_at as string | null) ?? now)
    : false;
  const { error } = await db.from("memberships").update({
    status,
    interval,
    price_cents: priceCents,
    stripe_subscription_id: sub.id,
    stripe_customer_id: stripeCustomer || membership.stripe_customer_id,
    current_period_end: periodEnd,
    cancel_at_period_end: status === "canceled" ? false : Boolean(sub.cancel_at_period_end),
    canceled_at: status === "canceled" ? (membership.canceled_at ?? now) : membership.canceled_at,
    terms_accepted_at: membership.terms_accepted_at ?? (status === "active" ? now : null),
    terms_version: membership.terms_version ?? (status === "active" ? TERMS_VERSION : null),
    minimum_term_ends_at: membership.minimum_term_ends_at
      ?? (typeof sub.metadata?.minimum_term_ends_at === "string" ? sub.metadata.minimum_term_ends_at : null),
    intro_ends_at: typeof membership.intro_price_cents === "number"
      ? ((was === "incomplete" || was === "canceled" || !membership.intro_ends_at)
        ? introEndsAt(now, interval, typeof membership.intro_months === "number" ? membership.intro_months : null)
        : membership.intro_ends_at)
      : null,
  }).eq("id", membership.id);
  if (error) throw error;

  const { data: plan } = await db.from("membership_plans").select("*").eq("id", membership.plan_id).maybeSingle();
  if (status === "active" && plan) {
    await ensureIncludedVisits(db, membership, plan as Row);
    await ensureYearlyVisitJob(db, membership, plan as Row);
  }
  if (justCanceled && membership.service_plan_id) {
    await db.from("service_plans").update({ status: "canceled" }).eq("id", membership.service_plan_id).eq("owner_id", membership.owner_id);
  }

  const planName = String(plan?.name ?? "Membership");
  const { data: customer } = await db.from("customers").select("id,name,email,portal_token").eq("id", membership.customer_id).maybeSingle();
  const customerName = String(customer?.name ?? "A customer");

  if (status === "active" && !membership.ack_sent_at && customer) {
    const claimed = await db.from("memberships").update({ ack_sent_at: now }).eq("id", membership.id).is("ack_sent_at", null).select("id");
    if (claimed.error) throw claimed.error;
    if (claimed.data && claimed.data.length) {
      try {
        await sendAck(db, biz as Row, customer as Row, planName, priceCents, interval, periodEnd, Number(plan?.minimum_months) || null, {
          mode: membership.early_cancel_mode,
          flatCents: typeof membership.early_cancel_flat_cents === "number" ? membership.early_cancel_flat_cents : null,
        }, introStillOpen(typeof membership.intro_ends_at === "string" ? membership.intro_ends_at : introEndsAt(now, interval, typeof membership.intro_months === "number" ? membership.intro_months : null)) ? {
          priceCents: typeof membership.intro_price_cents === "number" ? membership.intro_price_cents : null,
          months: typeof membership.intro_months === "number" ? membership.intro_months : null,
        } : null);
      } catch (e) {
        await db.from("memberships").update({ ack_sent_at: null }).eq("id", membership.id);
        throw e;
      }
    }
  }

  try {
    if (status === "past_due" && was !== "past_due") {
      await notifyAccount(db, String(membership.owner_id), {
        title: `Membership payment failed`,
        body: `${customerName}'s ${planName} payment did not go through. They can update their card from the customer portal.`,
        link: "/memberships",
      });
    } else if (justCanceled) {
      await notifyAccount(db, String(membership.owner_id), {
        title: "Membership canceled",
        body: `${customerName}'s ${planName} membership is canceled.`,
        link: "/memberships",
      });
    } else if (!wasCancel && sub.cancel_at_period_end && status === "active") {
      await notifyAccount(db, String(membership.owner_id), {
        title: `Membership will cancel`,
        body: `${customerName}'s ${planName} membership cancels on ${longDate(periodEnd) || "the renewal date"}. Member pricing stays until then.`,
        link: "/memberships",
      });
    }
  } catch (e) {
    console.error("membership notice", e);
  }
}

async function sendRenewalReceipt(db: Db, membershipId: string, amountCents: number) {
  const { data: membership, error } = await db.from("memberships").select("id,owner_id,customer_id,plan_id").eq("id", membershipId).maybeSingle();
  if (error) throw error;
  if (!membership) return;
  const [{ data: biz }, { data: customer }, { data: plan }] = await Promise.all([
    db.from("business").select("name,phone,email,email_templates,lead_key,portal_slug").eq("owner_id", membership.owner_id).maybeSingle(),
    db.from("customers").select("name,email,portal_token").eq("id", membership.customer_id).maybeSingle(),
    db.from("membership_plans").select("name").eq("id", membership.plan_id).maybeSingle(),
  ]);
  const to = String(customer?.email ?? "").trim();
  if (!to || !biz) return;
  const brand = String(biz.name || "Your contractor");
  const first = String(customer?.name ?? "").split(" ")[0] || "there";
  const planName = String(plan?.name ?? "Membership");
  const amt = dollars(amountCents);
  const token = String(customer?.portal_token ?? "");
  const portal = token ? `${appUrl()}/portal.html?t=${encodeURIComponent(token)}` : "";
  const manage = customerManageUrl(PUBLIC_SITE_URL, appUrl(), biz);
  const again = managePlanAgainSentence(manage);
  await sendEmail({
    to,
    replyTo: String(biz.email || "") || undefined,
    fromName: brand,
    subject: `Receipt for your ${planName} membership`,
    text: `Hi ${first}, we received your ${planName} payment of ${amt}. Thank you.\n\nYou can update your card or cancel online${portal ? `: ${portal}` : ""}.\n\n${again}\n\n${brand}`,
    html: emailHtml({
      brand,
      style: getStyle(biz.email_templates),
      heading: "Thank you for your payment",
      paragraphs: [`Hi ${first}, we received your ${planName} payment. Thank you for choosing ${brand}.`, again].filter(Boolean),
      rows: [{ label: "Amount paid", value: amt }, { label: "Plan", value: planName }, { label: "Date", value: longDate(new Date().toISOString()) }],
      button: portal ? { label: "Manage or cancel", url: portal } : manage ? { label: "Manage my plan", url: manage } : undefined,
      fine: biz.phone ? `Questions? Call ${biz.phone} or reply to this email.` : "Questions? Reply to this email.",
    }),
  });
}

async function recordPaidMembershipInvoice(db: Db, account: string, inv: Record<string, unknown>) {
  const subId = invoiceSubscriptionId(inv);
  if (!subId) return;
  const refs = invoicePaymentRefs(inv);
  if (!refs.amountCents || refs.amountCents < 1) return;
  if (!refs.invoiceId && !refs.chargeId) return;
  const { data: membership, error } = await db.from("memberships").select("id,owner_id,customer_id").eq("stripe_subscription_id", subId).maybeSingle();
  if (error) throw error;
  if (!membership) return;
  const { data: biz, error: bizErr } = await db.from("business").select("stripe_account_id").eq("owner_id", membership.owner_id).maybeSingle();
  if (bizErr) throw bizErr;
  if (biz?.stripe_account_id !== account) return;
  const paidUnix = refs.paidAtUnix || Math.floor(Date.now() / 1000);
  let earlier = 0;
  let already = false;
  try {
    const prior = await db.from("membership_payments").select("id", { count: "exact", head: true }).eq("membership_id", membership.id);
    if (prior.error) throw prior.error;
    earlier = prior.count ?? 0;
    if (refs.invoiceId) {
      const found = await db.from("membership_payments").select("id").eq("stripe_invoice_id", refs.invoiceId).maybeSingle();
      if (found.error) throw found.error;
      already = Boolean(found.data);
    } else if (refs.chargeId) {
      const found = await db.from("membership_payments").select("id").eq("stripe_charge_id", refs.chargeId).maybeSingle();
      if (found.error) throw found.error;
      already = Boolean(found.data);
    }
    await upsertMembershipPayment(db, {
      owner_id: membership.owner_id,
      membership_id: membership.id,
      customer_id: membership.customer_id,
      amount_cents: refs.amountCents,
      refunded_cents: 0,
      stripe_invoice_id: refs.invoiceId,
      stripe_charge_id: refs.chargeId,
      stripe_payment_intent_id: refs.paymentIntentId,
      stripe_refund_id: null,
      paid_at: new Date(paidUnix * 1000).toISOString(),
    });
  } catch (e) {
    if (missingRelation(e)) {
      console.error("membership payments table missing", e);
      return;
    }
    throw e;
  }
  // The first charge is the signup confirmation. Later charges get a receipt with the manage-plan page.
  if (!already && earlier > 0) {
    try {
      await sendRenewalReceipt(db, membership.id, refs.amountCents);
    } catch (e) {
      console.error("membership receipt", e);
    }
  }
}

/** Stripe refunded a connected-account charge. Record it when it belongs to a membership, and tell the contractor. */
async function recordRefundedMembershipCharge(stripe: Stripe, db: Db, account: string, chargeObj: Record<string, unknown>) {
  const id = typeof chargeObj.id === "string" ? chargeObj.id : "";
  if (!id) return;
  const charge = await stripe.charges.retrieve(id, { stripeAccount: account });
  const direct = await db.from("membership_payments").select("id,owner_id,membership_id,customer_id,amount_cents").eq("stripe_charge_id", id).maybeSingle();
  if (!direct.error && direct.data && !subscriptionIdOf(charge.invoice)) {
    const amount = charge.amount;
    const refunded = Math.min(amount, charge.amount_refunded ?? 0);
    await db.from("membership_payments").update({ refunded_cents: refunded }).eq("id", direct.data.id);
    await notifyAccount(db, direct.data.owner_id, {
      title: "Early-cancellation fee refunded",
      body: `${dollars(refunded)} of the early-cancellation fee was refunded.`,
      link: "/memberships",
    });
    return;
  }
  const invoiceId = subscriptionIdOf(charge.invoice);
  if (!invoiceId) return;
  const inv = await stripe.invoices.retrieve(invoiceId, { stripeAccount: account });
  const subId = invoiceSubscriptionId(inv as unknown as Record<string, unknown>);
  if (!subId) return;
  const { data: membership, error } = await db.from("memberships").select("id,owner_id,customer_id,plan_id").eq("stripe_subscription_id", subId).maybeSingle();
  if (error) throw error;
  if (!membership) return;
  const { data: biz, error: bizErr } = await db.from("business").select("stripe_account_id").eq("owner_id", membership.owner_id).maybeSingle();
  if (bizErr) throw bizErr;
  if (biz?.stripe_account_id !== account) return;
  const amount = charge.amount;
  const refunded = charge.amount_refunded ?? 0;
  if (amount > 0) {
    const pi = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id ?? null;
    try {
      await upsertMembershipPayment(db, {
        owner_id: membership.owner_id,
        membership_id: membership.id,
        customer_id: membership.customer_id,
        amount_cents: amount,
        refunded_cents: Math.min(amount, refunded),
        stripe_invoice_id: invoiceId,
        stripe_charge_id: charge.id,
        stripe_payment_intent_id: pi,
        stripe_refund_id: null,
        paid_at: new Date((charge.created || Math.floor(Date.now() / 1000)) * 1000).toISOString(),
      });
    } catch (e) {
      if (!missingRelation(e)) throw e;
      console.error("membership payments table missing", e);
    }
  }
  const [{ data: customer }, { data: plan }] = await Promise.all([
    db.from("customers").select("name").eq("id", membership.customer_id).maybeSingle(),
    db.from("membership_plans").select("name").eq("id", membership.plan_id).maybeSingle(),
  ]);
  await notifyAccount(db, membership.owner_id, {
    title: "Membership charge refunded",
    body: `${customer?.name ?? "A member"}'s ${plan?.name ?? "membership"} charge: ${dollars(refunded)} was refunded.`,
    link: "/memberships",
  });
}

async function notifyChargeRisk(stripe: Stripe, db: Db, account: string, chargeId: string, title: string, detail: string) {
  const charge = await stripe.charges.retrieve(chargeId, { stripeAccount: account });
  const invoiceId = subscriptionIdOf(charge.invoice);
  if (!invoiceId) return;
  const inv = await stripe.invoices.retrieve(invoiceId, { stripeAccount: account });
  const subId = invoiceSubscriptionId(inv as unknown as Record<string, unknown>);
  if (!subId) return;
  const { data: membership } = await db.from("memberships").select("id,owner_id,customer_id,plan_id").eq("stripe_subscription_id", subId).maybeSingle();
  if (!membership) return;
  const { data: biz } = await db.from("business").select("stripe_account_id").eq("owner_id", membership.owner_id).maybeSingle();
  if (biz?.stripe_account_id !== account) return;
  const [{ data: customer }, { data: plan }] = await Promise.all([
    db.from("customers").select("name").eq("id", membership.customer_id).maybeSingle(),
    db.from("membership_plans").select("name").eq("id", membership.plan_id).maybeSingle(),
  ]);
  await notifyAccount(db, membership.owner_id, {
    title,
    body: `${customer?.name ?? "A member"}'s ${plan?.name ?? "membership"} charge: ${detail}`,
    link: "/memberships",
  });
}

/** Connect webhook events for memberships. Ignores one-time invoice payments. Throws on a retryable failure. */
export async function handleConnectMembership(stripe: Stripe, db: Db, event: { type: string; account?: string | null; data: { object: unknown } }): Promise<void> {
  const account = event.account || "";
  if (!account) return;
  const obj = (event.data.object ?? {}) as Record<string, unknown>;
  const type = event.type;

  if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
    const meta = (obj.metadata ?? {}) as Record<string, string>;
    if (obj.mode !== "subscription" && meta.kind !== "membership") return;
    const paid = obj.payment_status === "paid" || obj.payment_status === "no_payment_required";
    if (!paid) return;
    const subId = subscriptionIdOf(obj.subscription);
    if (!subId) return;
    const sub = await stripe.subscriptions.retrieve(subId, { stripeAccount: account });
    await applySubscription(stripe, db, account, sub, { checkoutSessionId: typeof obj.id === "string" ? obj.id : undefined });
    return;
  }

  if (type === "customer.subscription.created" || type === "customer.subscription.updated" || type === "customer.subscription.deleted") {
    await applySubscription(stripe, db, account, obj as unknown as Stripe.Subscription, { deleted: type === "customer.subscription.deleted" });
    return;
  }

  if (type === "invoice.paid" || type === "invoice.payment_failed") {
    const subId = invoiceSubscriptionId(obj);
    if (!subId) return;
    const sub = await stripe.subscriptions.retrieve(subId, { stripeAccount: account });
    await applySubscription(stripe, db, account, sub, { forcePastDue: type === "invoice.payment_failed" });
    if (type === "invoice.paid") await recordPaidMembershipInvoice(db, account, obj);
    return;
  }

  if (type === "charge.refunded") {
    await recordRefundedMembershipCharge(stripe, db, account, obj);
    return;
  }

  if (type === "charge.dispute.created") {
    const chargeId = subscriptionIdOf(obj.charge);
    if (!chargeId) return;
    await notifyChargeRisk(stripe, db, account, chargeId, "Membership charge disputed", "The cardholder opened a dispute. Answer it in your Stripe dashboard.");
    return;
  }

  if (type === "radar.early_fraud_warning.created") {
    const chargeId = subscriptionIdOf(obj.charge);
    if (!chargeId) return;
    await notifyChargeRisk(stripe, db, account, chargeId, "Membership charge flagged", "Stripe Radar flagged this charge. Review it in your Stripe dashboard.");
  }
}

export async function portalMembershipPayload(db: Db, ownerId: string, customerId: string, stripeConnected: boolean, featureOn: boolean) {
  const { data: rows, error } = await db.from("memberships").select("id,plan_id,status,interval,price_cents,intro_price_cents,intro_months,intro_ends_at,stripe_subscription_id,current_period_end,cancel_at_period_end,created_at,minimum_term_ends_at,early_cancel_mode,early_cancel_flat_cents").eq("customer_id", customerId).order("created_at", { ascending: false });
  if (error) {
    console.error("membership portal", error);
    return { membership: null, plans: [] as Row[], can_join: false };
  }
  const list = (rows ?? []) as Row[];
  const open = list.find((m) => m.status === "active" || m.status === "past_due" || m.status === "incomplete") ?? null;
  let membership: Row | null = null;
  if (open) {
    const { data: plan } = await db.from("membership_plans").select("name,perks,description,minimum_months").eq("id", open.plan_id).maybeSingle();
    const quote = earlyCancelQuote({
      mode: open.early_cancel_mode,
      flatCents: typeof open.early_cancel_flat_cents === "number" ? open.early_cancel_flat_cents : null,
      monthlyPriceCents: typeof open.price_cents === "number" ? open.price_cents : null,
      minimumTermEndsAt: typeof open.minimum_term_ends_at === "string" ? open.minimum_term_ends_at : null,
      introPriceCents: typeof open.intro_price_cents === "number" ? open.intro_price_cents : null,
      introEndsAt: typeof open.intro_ends_at === "string" ? open.intro_ends_at : null,
    });
    const introOpen = introStillOpen(typeof open.intro_ends_at === "string" ? open.intro_ends_at : null);
    membership = {
      id: open.id,
      plan_name: plan?.name ?? "Membership",
      perks: plan?.perks ?? "",
      description: plan?.description ?? "",
      status: open.status,
      interval: open.interval,
      price_cents: open.price_cents,
      intro_price_cents: introOpen ? (open.intro_price_cents ?? null) : null,
      intro_months: introOpen ? (open.intro_months ?? null) : null,
      intro_ends_at: introOpen ? (open.intro_ends_at ?? null) : null,
      current_period_end: open.current_period_end,
      cancel_at_period_end: open.cancel_at_period_end,
      minimum_term_ends_at: open.minimum_term_ends_at ?? null,
      minimum_months: plan?.minimum_months ?? null,
      early_cancel_blocked: quote.state === "blocked",
      early_cancel_fee_cents: quote.state === "fee" ? quote.cents : null,
    };
  }
  if (!featureOn) return { membership, plans: [] as Row[], can_join: false };
  const { data: plans, error: planErr } = await db.from("membership_plans").select("id,name,description,perks,monthly_price_cents,yearly_price_cents,monthly_intro_price_cents,monthly_intro_months,yearly_intro_price_cents,minimum_months,early_cancel_mode,early_cancel_flat_cents").eq("owner_id", ownerId).eq("active", true).order("name");
  if (planErr) {
    console.error("membership plans", planErr);
    return { membership, plans: [], can_join: false };
  }
  const joining = !open || open.status === "canceled" || open.status === "incomplete";
  const visiblePlans = ((plans ?? []) as Row[]).map((plan) => introAlreadyUsed(list, String(plan.id)) ? withoutIntroPricing(plan) : plan);
  return { membership, plans: visiblePlans, can_join: Boolean(stripeConnected) && joining && visiblePlans.length > 0 };
}
