// Public: a customer starts a membership from their portal link or from a quote that offered plans.
// Deploy with --no-verify-jwt.
// The card is charged on the contractor's connected account. No application fee.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { startMembershipCheckout, type MemberInterval } from "../_shared/membership.ts";
import { readOfferedPlanIds } from "../_shared/offeredPlans.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { assertFeature } from "../_shared/plan.ts";
import { allowedAppUrl, portalPayReturn } from "../_shared/safeUrl.ts";
import { admin, appUrl, assertBilling, env, handler, HttpError, json } from "../_shared/util.ts";

function quotePayReturn(returnTo: unknown, appBase: string, token: string): string {
  if (typeof returnTo === "string" && allowedAppUrl(returnTo, appBase)) return returnTo;
  return `${appBase}/quote.html?t=${encodeURIComponent(String(token))}`;
}

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("membership-checkout", clientIp(req), 12, 60 * 60);
  const body = await req.json().catch(() => ({}));
  const token = typeof body.t === "string" ? body.t : "";
  const quoteToken = typeof body.quote_t === "string" ? body.quote_t : "";
  const planId = typeof body.plan_id === "string" ? body.plan_id : "";
  const interval: MemberInterval | null = body.interval === "year" || body.interval === "month" ? body.interval : null;
  if ((token.length < 16 && quoteToken.length < 16) || !planId || !interval) throw new HttpError(400, "Invalid request");
  if (body.terms_accepted !== true) throw new HttpError(400, "Agree to the automatic renewal terms to continue.");
  const db = admin();
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });

  if (quoteToken.length >= 16) {
    const { data: est } = await db.from("estimates").select("id,owner_id,customer_id,status,offered_plan_ids").eq("public_token", quoteToken).maybeSingle();
    if (!est) throw new HttpError(404, "This quote link is not valid");
    if (est.status !== "sent" && est.status !== "approved") throw new HttpError(409, "This quote is not ready yet");
    const offered = readOfferedPlanIds(est.offered_plan_ids);
    if (!offered.includes(planId)) throw new HttpError(409, "That plan is not offered on this quote.");
    await assertBilling(est.owner_id);
    await assertFeature(est.owner_id, "memberships");
    const back = quotePayReturn(body.return_to, appUrl(), quoteToken);
    const { url } = await startMembershipCheckout(stripe, db, {
      ownerId: est.owner_id,
      customerId: est.customer_id,
      planId,
      interval,
      termsAccepted: true,
      returnUrl: back,
    });
    return json({ url });
  }

  const { data: cust } = await db.from("customers").select("id,owner_id").eq("portal_token", token).maybeSingle();
  if (!cust) throw new HttpError(404, "This link is not valid");
  await assertBilling(cust.owner_id);
  await assertFeature(cust.owner_id, "memberships");
  const back = portalPayReturn(body.return_to, appUrl(), token);
  const { url } = await startMembershipCheckout(stripe, db, {
    ownerId: cust.owner_id,
    customerId: cust.id,
    planId,
    interval,
    termsAccepted: true,
    returnUrl: back,
  });
  return json({ url });
});
