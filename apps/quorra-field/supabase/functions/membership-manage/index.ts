// Signed-in staff: email or copy a membership signup link, or cancel a membership.
// The account owner can also refund the latest paid invoice, or end a membership that is already set to cancel.
// Checkout and refunds run on the contractor's connected account. No application fee. Leave Verify JWT ON.
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { cancelCustomerMembership, chargeEarlyCancelFee, refundCustomerMembership, startMembershipCheckout, type MemberInterval } from "../_shared/membership.ts";
import { assertFeature } from "../_shared/plan.ts";
import { portalPayReturn } from "../_shared/safeUrl.ts";
import { accountOwner, admin, appUrl, assertBilling, billingOwner, env, handler, HttpError, json, requireUser } from "../_shared/util.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const owner = await accountOwner(user.id);
  const body = await req.json().catch(() => ({}));
  const action = body.action === "checkout" || body.action === "cancel" || body.action === "refund" || body.action === "end" ? body.action : "";
  if (!action) throw new HttpError(400, "Invalid request");
  const db = admin();
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });

  if (action === "refund") {
    const ownerId = await billingOwner(user.id, ["Owner"], "Only the account owner can refund a membership payment.");
    const id = typeof body.membership_id === "string" ? body.membership_id : "";
    if (!id) throw new HttpError(400, "Missing membership");
    let amount: number | null = null;
    if (body.amount_cents != null && body.amount_cents !== "") {
      if (typeof body.amount_cents !== "number" || !Number.isInteger(body.amount_cents)) throw new HttpError(400, "Enter a refund amount in cents.");
      amount = body.amount_cents;
    }
    return json(await refundCustomerMembership(stripe, db, ownerId, id, { amountCents: amount, cancel: body.cancel === true }));
  }

  if (action === "end") {
    const ownerId = await billingOwner(user.id, ["Owner"], "Only the account owner can end a membership now.");
    const id = typeof body.membership_id === "string" ? body.membership_id : "";
    if (!id) throw new HttpError(400, "Missing membership");
    return json(await cancelCustomerMembership(stripe, db, ownerId, id, { immediate: true, requireScheduled: true }));
  }

  if (action === "cancel") {
    const id = typeof body.membership_id === "string" ? body.membership_id : "";
    if (!id) throw new HttpError(400, "Missing membership");
    if (body.charge_fee === true) await chargeEarlyCancelFee(stripe, db, owner, id, user.email || "Staff");
    return json(await cancelCustomerMembership(stripe, db, owner, id));
  }

  await assertFeature(owner, "memberships");
  await assertBilling(owner);
  const customerId = typeof body.customer_id === "string" ? body.customer_id : "";
  const planId = typeof body.plan_id === "string" ? body.plan_id : "";
  const interval: MemberInterval | null = body.interval === "year" || body.interval === "month" ? body.interval : null;
  if (!customerId || !planId || !interval) throw new HttpError(400, "Pick a customer, a plan, and monthly or yearly.");
  const { data: cust } = await db.from("customers").select("portal_token").eq("id", customerId).eq("owner_id", owner).maybeSingle();
  if (!cust) throw new HttpError(404, "Customer not found");
  const token = String(cust.portal_token ?? "");
  const back = token ? portalPayReturn(null, appUrl(), token) : `${appUrl()}/portal.html`;
  const started = await startMembershipCheckout(stripe, db, {
    ownerId: owner,
    customerId,
    planId,
    interval,
    termsAccepted: false,
    servicePlanId: typeof body.service_plan_id === "string" && body.service_plan_id ? body.service_plan_id : null,
    returnUrl: back,
    sendEmail: body.send_email === true,
  });
  return json({ url: started.url, intro_price_cents: started.intro_price_cents, intro_months: started.intro_months, intro_ends_at: started.intro_ends_at });
});
