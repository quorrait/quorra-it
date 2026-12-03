// Change plan, cancel at period end, or resume, all from inside the app (no Stripe screens). Signed-in owner only (Verify JWT ON).
// Secrets: STRIPE_SECRET_KEY (needs Subscriptions: write), STRIPE_PRICE_<PLAN> and STRIPE_PRICE_<PLAN>_ANNUAL.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { accountOwner, billingOwner, admin, env, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { activeLogins, downgradeLoginMessage } from "../_shared/plan.ts";
import { prorationForPlanChange, subscriptionPatchAfterPlanChange } from "../_shared/trialOffer.ts";
import { replaceTrialPlan } from "../_shared/trialSchedule.ts";
import { dealMetadataPatch, dropLaunchPromo, lookupDeal, planChangePrice, type Interval, type PlanChangePrice } from "../_shared/deals.ts";

/** Launch coupons that apply to monthly prices only. Annual prices already include 10% off. */
function promoCouponIds(): Set<string> {
  const ids = new Set<string>(["DISPATCH_LAUNCH_50_3MO"]);
  const fromEnv = Deno.env.get("STRIPE_PROMO_COUPON")?.trim();
  if (fromEnv) ids.add(fromEnv);
  return ids;
}

type DiscountRef = { discount?: string; coupon?: string };
type SubWithDiscounts = Stripe.Subscription & {
  discount?: Stripe.Discount | string | null;
  discounts?: Array<Stripe.Discount | string> | null;
};

function couponIdOf(d: Stripe.Discount | string): string | undefined {
  if (typeof d === "string") return undefined;
  const coupon = d.coupon as Stripe.Coupon | string | undefined;
  return typeof coupon === "string" ? coupon : coupon?.id;
}

/** Discounts to send back on a price swap. Reusing the discount id keeps the original window. Never adds a coupon. */
function keptDiscounts(sub: SubWithDiscounts, dropLaunch: boolean): DiscountRef[] {
  const promos = promoCouponIds();
  const raw = [sub.discount, ...(sub.discounts ?? [])].filter((d): d is Stripe.Discount | string => Boolean(d));
  const seen = new Set<string>();
  const kept: DiscountRef[] = [];
  for (const d of raw) {
    const id = typeof d === "string" ? d : d.id;
    const couponId = couponIdOf(d);
    if (dropLaunch && couponId && promos.has(couponId)) continue;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    kept.push({ discount: id });
  }
  return kept;
}

function discountUpdate(sub: Stripe.Subscription, dropLaunch: boolean): { discounts: DiscountRef[] | "" } {
  const discounts = keptDiscounts(sub as SubWithDiscounts, dropLaunch);
  return { discounts: discounts.length ? discounts : "" };
}

const PLAN_LABEL: Record<string, string> = { basic: "Basic", essentials: "Essentials", enterprise: "Enterprise" };

/**
 * Record that this account has used its trial, and keep a live plan live.
 * Uses update, not upsert, so unspecified columns (including status) are not cleared.
 */
async function stampPlanChange(owner: string, email: string | undefined, stripe: Stripe, id: string, planLabel: string | null) {
  const db = admin();
  const live = await stripe.subscriptions.retrieve(id);
  const { data: prev } = await db.from("subscriptions").select("status, trial_used_at, comped, trialing, stripe_customer_id").eq("owner_id", owner).maybeSingle();
  const patch = subscriptionPatchAfterPlanChange({
    previous: prev,
    stripeStatus: live.status,
    plan: planLabel ?? "",
    trialing: live.status === "trialing",
    subscriptionId: live.id,
    applyPlanNow: Boolean(planLabel),
    now: new Date().toISOString(),
  });
  if (patch) {
    const { error } = await db.from("subscriptions").update(patch).eq("owner_id", owner);
    if (error) console.error("subscription stamp", error);
  }
  const customer = String(live.customer || prev?.stripe_customer_id || "");
  if (!customer) return;
  const { error } = await db.rpc("claim_trial", { p_email: email ?? "", p_card: null, p_customer: customer });
  if (error) console.error("trial ledger", error);
}

function dealMeta(existingDeal: string | undefined, choice: PlanChangePrice): { metadata: Record<string, string> } | Record<string, never> {
  const patch = dealMetadataPatch(choice.keepDeal, choice.dealCode, existingDeal);
  return patch ? { metadata: patch } : {};
}

async function loadSub(stripe: Stripe, id: string): Promise<Stripe.Subscription> {
  try {
    return await stripe.subscriptions.retrieve(id, { expand: ["discounts"] });
  } catch {
    return await stripe.subscriptions.retrieve(id);
  }
}

handler(async (req) => {
  const user = await requireUser(req);
  const owner = await billingOwner(user.id);
  const b = await req.json().catch(() => ({}));
  const db = admin();
  const { data: sub } = await db.from("subscriptions").select("stripe_subscription_id").eq("owner_id", owner).maybeSingle();
  if (!sub?.stripe_subscription_id) throw new HttpError(400, "No subscription yet. Subscribe first.");
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
  const id = sub.stripe_subscription_id as string;

  if (b.action === "cancel") {
    const c0 = await stripe.subscriptions.retrieve(id);
    if (c0.schedule) await stripe.subscriptionSchedules.release(typeof c0.schedule === "string" ? c0.schedule : c0.schedule.id);
    await stripe.subscriptions.update(id, { cancel_at_period_end: true });
    await db.from("subscriptions").update({ cancel_at_period_end: true }).eq("owner_id", owner);
    return json({ ok: true });
  }
  if (b.action === "resume") {
    const cur = await stripe.subscriptions.retrieve(id);
    // Stripe accepts only one of the two; clear whichever one is set.
    await stripe.subscriptions.update(id, cur.cancel_at ? { cancel_at: "" as unknown as undefined } : { cancel_at_period_end: false });
    await db.from("subscriptions").update({ cancel_at_period_end: false }).eq("owner_id", owner);
    return json({ ok: true });
  }
  if (b.action === "change") {
    const plan = String(b.plan ?? "").toLowerCase();
    if (!["basic", "essentials", "enterprise"].includes(plan)) throw new HttpError(400, "Unknown plan");
    const blocked = downgradeLoginMessage(await activeLogins(owner), plan);
    if (blocked) throw new HttpError(409, blocked);
    let cur = await loadSub(stripe, id);
    const toYear = b.interval === "year";
    const interval: Interval = toYear ? "year" : "month";
    const existingDeal = typeof cur.metadata?.deal === "string" ? cur.metadata.deal : undefined;
    const stayingOnDeal = Boolean(lookupDeal(existingDeal) && plan === lookupDeal(existingDeal)?.plan);
    const choice = planChangePrice({
      dealCode: existingDeal,
      targetPlan: plan,
      interval,
      standardPriceId: stayingOnDeal ? "" : env(`STRIPE_PRICE_${plan.toUpperCase()}${toYear ? "_ANNUAL" : ""}`),
      promoSecret: Deno.env.get("STRIPE_PROMO_COUPON"),
    });
    const priceId = choice.priceId;
    const item = cur.items.data[0];
    const yearly = (p: Stripe.Price) => (p.unit_amount ?? 0) * (p.recurring?.interval === "year" ? 1 : 12);
    const next = await stripe.prices.retrieve(priceId);
    if (next.id === item.price.id) {
      try { await stampPlanChange(owner, user.email, stripe, id, null); } catch (e) { console.error("trial stamp", e); }
      return json({ ok: true, mode: "same" });
    }
    const change = prorationForPlanChange(cur.status, yearly(next) > yearly(item.price));
    const dropLaunch = dropLaunchPromo(choice.keepDeal, interval);
    if (change === "none") {
      // Nothing has been paid. Switch the price now, do not invoice, and do not move the trial end.
      // always_invoice is never used here: a trial upgrade used to create a past_due invoice.
      if (typeof cur.trial_end === "number" && cur.trial_end * 1000 > Date.now()) {
        await replaceTrialPlan(stripe, cur, priceId, interval, choice.promoCoupon);
        const patch = dealMetadataPatch(choice.keepDeal, choice.dealCode, existingDeal);
        if (patch) await stripe.subscriptions.update(id, { metadata: patch });
        try { await stampPlanChange(owner, user.email, stripe, id, PLAN_LABEL[plan] ?? null); } catch (e) { console.error("trial stamp", e); }
        return json({ ok: true, mode: "trial_plan_change", trial_end: cur.trial_end });
      }
      if (cur.schedule) {
        await stripe.subscriptionSchedules.release(typeof cur.schedule === "string" ? cur.schedule : cur.schedule.id);
        cur = await loadSub(stripe, id);
      }
      await stripe.subscriptions.update(id, {
        items: [{ id: cur.items.data[0].id, price: priceId }],
        proration_behavior: "none",
        cancel_at_period_end: false,
        ...discountUpdate(cur, dropLaunch),
        ...dealMeta(typeof cur.metadata?.deal === "string" ? cur.metadata.deal : undefined, choice),
      });
      try { await stampPlanChange(owner, user.email, stripe, id, PLAN_LABEL[plan] ?? null); } catch (e) { console.error("trial stamp", e); }
      return json({ ok: true, mode: "trial_plan_change", trial_end: cur.trial_end ?? null });
    }
    // An earlier scheduled downgrade would block a direct change, so drop it first.
    if (cur.schedule) { await stripe.subscriptionSchedules.release(typeof cur.schedule === "string" ? cur.schedule : cur.schedule.id); cur = await loadSub(stripe, id); }
    const currentItem = cur.items.data[0];
    const dealOnSub = typeof cur.metadata?.deal === "string" ? cur.metadata.deal : undefined;
    if (change === "always_invoice") {
      // Paid upgrade: switch now and charge the prorated difference for the rest of the period.
      await stripe.subscriptions.update(id, {
        items: [{ id: currentItem.id, price: priceId }],
        proration_behavior: "always_invoice",
        cancel_at_period_end: false,
        ...discountUpdate(cur, dropLaunch),
        ...dealMeta(dealOnSub, choice),
      });
      try { await stampPlanChange(owner, user.email, stripe, id, PLAN_LABEL[plan] ?? null); } catch (e) { console.error("trial stamp", e); }
      return json({ ok: true, mode: "upgrade" });
    }
    // Downgrade: no refund, the new plan starts at the next billing date. The current phase keeps its discount; an annual phase does not keep the monthly coupon.
    const sch = await stripe.subscriptionSchedules.create({ from_subscription: id });
    const ph = sch.phases[0];
    const onYearNow = currentItem.price.recurring?.interval === "year";
    await stripe.subscriptionSchedules.update(sch.id, {
      end_behavior: "release",
      phases: [
        { items: [{ price: currentItem.price.id, quantity: 1 }], start_date: ph.start_date, end_date: ph.end_date, discounts: keptDiscounts(cur as SubWithDiscounts, onYearNow) },
        { items: [{ price: priceId, quantity: 1 }], discounts: keptDiscounts(cur as SubWithDiscounts, dropLaunch) },
      ],
    });
    const patch = dealMetadataPatch(choice.keepDeal, choice.dealCode, dealOnSub);
    if (patch) await stripe.subscriptions.update(id, { metadata: patch });
    try { await stampPlanChange(owner, user.email, stripe, id, null); } catch (e) { console.error("trial stamp", e); }
    return json({ ok: true, mode: "downgrade", effective: ph.end_date });
  }
  throw new HttpError(400, "Unknown action");
});
