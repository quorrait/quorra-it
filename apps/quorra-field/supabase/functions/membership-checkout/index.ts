// Public: a customer starts a membership from their portal link. Deploy with --no-verify-jwt.
// The card is charged on the contractor's connected account. No application fee.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { startMembershipCheckout, type MemberInterval } from "../_shared/membership.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { assertFeature } from "../_shared/plan.ts";
import { portalPayReturn } from "../_shared/safeUrl.ts";
import { admin, appUrl, assertBilling, env, handler, HttpError, json } from "../_shared/util.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("membership-checkout", clientIp(req), 12, 60 * 60);
  const body = await req.json().catch(() => ({}));
  const token = typeof body.t === "string" ? body.t : "";
  const planId = typeof body.plan_id === "string" ? body.plan_id : "";
  const interval: MemberInterval | null = body.interval === "year" || body.interval === "month" ? body.interval : null;
  if (token.length < 16 || !planId || !interval) throw new HttpError(400, "Invalid request");
  if (body.terms_accepted !== true) throw new HttpError(400, "Agree to the automatic renewal terms to continue.");
  const db = admin();
  const { data: cust } = await db.from("customers").select("id,owner_id").eq("portal_token", token).maybeSingle();
  if (!cust) throw new HttpError(404, "This link is not valid");
  await assertBilling(cust.owner_id);
  await assertFeature(cust.owner_id, "memberships");
  const back = portalPayReturn(body.return_to, appUrl(), token);
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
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
