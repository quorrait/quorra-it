// Public: update the card or cancel a membership from the customer portal. Deploy with --no-verify-jwt.
// Cancel is one confirmation on our page, then Stripe stops the renewal. California requires online cancel when signup was online.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { cancelCustomerMembership, membershipCardUrl } from "../_shared/membership.ts";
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
  const { data: membership, error } = await db.from("memberships").select("id,status").eq("customer_id", cust.id).in("status", ["active", "past_due", "incomplete"]).maybeSingle();
  if (error) throw error;
  if (!membership) throw new HttpError(404, "No membership to update");
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
  if (action === "card") {
    const back = portalPayReturn(body.return_to, appUrl(), token);
    const url = await membershipCardUrl(stripe, db, cust.owner_id, cust.id, back);
    return json({ url });
  }
  const result = await cancelCustomerMembership(stripe, db, cust.owner_id, membership.id);
  return json(result);
});
