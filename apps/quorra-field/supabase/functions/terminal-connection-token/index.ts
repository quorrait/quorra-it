// Connection token for Tap to Pay. Signed-in user only (Verify JWT ON).
// The token and the location are created on the contractor's connected Stripe account (direct charges).
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { admin, assertBilling, env, handler, HttpError, json, requireUser, accountOwner } from "../_shared/util.ts";
import { parseUsAddress } from "../_shared/usAddress.ts";
import { terminalLocationNeedsUpdate } from "../_shared/terminalLocation.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const ownerId = await accountOwner(user.id);
  await assertBilling(ownerId);
  const db = admin();
  const { data: biz } = await db.from("business").select("name, address, stripe_account_id, stripe_connected, terminal_location_id").eq("owner_id", ownerId).maybeSingle();
  if (!biz?.stripe_account_id || !biz.stripe_connected) throw new HttpError(400, "Connect Stripe in Settings first");
  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
  const account = biz.stripe_account_id as string;
  const opts = { stripeAccount: account };
  const displayName = (biz.name || "Business").slice(0, 1000);
  const address = parseUsAddress(biz.address);
  if (!address) throw new HttpError(400, "Set your business address in Settings as street, city, state, and ZIP before using Tap to Pay.");

  let locationId = biz.terminal_location_id as string | null;
  if (locationId) {
    try {
      const existing = await stripe.terminal.locations.retrieve(locationId, opts);
      if ("deleted" in existing && existing.deleted) {
        locationId = null;
      } else if (terminalLocationNeedsUpdate(existing, displayName, address)) {
        await stripe.terminal.locations.update(locationId, { display_name: displayName, address }, opts);
      }
    } catch {
      locationId = null;
    }
  }
  if (!locationId) {
    const location = await stripe.terminal.locations.create({
      display_name: displayName,
      address,
    }, opts);
    locationId = location.id;
    await db.from("business").update({ terminal_location_id: locationId }).eq("owner_id", ownerId);
  }

  const token = await stripe.terminal.connectionTokens.create({ location: locationId }, opts);
  return json({ secret: token.secret, location_id: locationId, merchant_name: displayName });
});
