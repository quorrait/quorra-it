// Public: update the card or cancel a membership from the customer portal. Deploy with --no-verify-jwt.
// The card update is a Stripe Billing Portal session on the contractor's connected account.
// Cancel is one confirmation on our page. It stops at period end, including a past-due plan, so the customer is not charged again. California requires that online signup can be canceled online.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { cancelCustomerMembership, chargeEarlyCancelFee, membershipCardUrl } from "../_shared/membership.ts";
import { earlyCancelQuote, minimumTermMessage } from "../_shared/membershipVisit.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { portalPayReturn } from "../_shared/safeUrl.ts";
import { admin, appUrl, env, handler, HttpError, json } from "../_shared/util.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("membership-portal", clientIp(req), 20, 60 * 60);
  const body = await req.json().catch(() => ({}));
  const token = typeof body.t === "string" ? body.t : "";
  const action = body.action === "card" || body.action === "cancel" ? body.action : "";
  if (token.length < 16 || !action) throw new HttpError(400, "Invalid request");
  const db = admin();
  const { data: cust } = await db.from("customers").select("id,owner_id").eq("portal_token", token).maybeSingle();
  if (!cust) throw new HttpError(404, "This link is not valid");
  const { data: membership, error } = await db.from("memberships").select("id,status,plan_id,price_cents,intro_price_cents,intro_ends_at,minimum_term_ends_at,early_cancel_mode,early_cancel_flat_cents").eq("customer_id", cust.id).in("status", ["active", "past_due", "incomplete"]).maybeSingle();
  if (error) throw error;
  if (!membership) throw new HttpError(404, "No membership to update");
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
  if (action === "card") {
    const back = portalPayReturn(body.return_to, appUrl(), token);
    const url = await membershipCardUrl(stripe, db, cust.owner_id, cust.id, back);
    return json({ url });
  }
  const quote = earlyCancelQuote({
    mode: membership.early_cancel_mode,
    flatCents: membership.early_cancel_flat_cents,
    monthlyPriceCents: membership.price_cents,
    minimumTermEndsAt: membership.minimum_term_ends_at,
    introPriceCents: membership.intro_price_cents,
    introEndsAt: membership.intro_ends_at,
  });
  if (quote.state === "blocked") {
    const { data: plan } = await db.from("membership_plans").select("minimum_months").eq("id", membership.plan_id).maybeSingle();
    throw new HttpError(409, minimumTermMessage(String(membership.minimum_term_ends_at), Number(plan?.minimum_months) || null));
  }
  if (quote.state === "fee") {
    const confirmed = body.confirm_fee_cents;
    if (confirmed !== quote.cents) throw new HttpError(409, "The early-cancellation fee changed. Refresh this page and try again.");
    await chargeEarlyCancelFee(stripe, db, cust.owner_id, membership.id, "Customer");
  }
  const result = await cancelCustomerMembership(stripe, db, cust.owner_id, membership.id, { atPeriodEnd: true, skipMinimumTerm: quote.state === "fee" });
  return json(result);
});
