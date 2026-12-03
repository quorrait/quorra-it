// Step 1 of signup: collects and verifies the card BEFORE any account exists. Public (deploy with Verify JWT OFF).
// Secrets: STRIPE_SECRET_KEY, STRIPE_PUBLISHABLE_KEY, STRIPE_PRICE_BASIC / _ESSENTIALS / _ENTERPRISE (and _ANNUAL).
import Stripe from "https://esm.sh/stripe@16.12.0?target=denonext";
import { admin, env, handler, HttpError, json } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { signupSessionFields } from "../_shared/deals.ts";
import { TERMS_VERSION, acceptedTerms } from "../_shared/terms.ts";

handler(async (req) => {
  await rateLimit("signup-checkout", clientIp(req), 8, 60 * 60);
  const b = await req.json().catch(() => ({}));
  const email = String(b.email ?? "").trim().toLowerCase();
  const name = String(b.name ?? "").trim().slice(0, 80);
  const business = String(b.business ?? "").trim().slice(0, 100);
  const choice = signupSessionFields({ plan: b.plan, interval: b.interval, deal: b.deal });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  if (!name) throw new HttpError(400, "Enter your name.");
  if (!business) throw new HttpError(400, "Enter your business name.");
  if (!choice.accepted) throw new HttpError(400, "Unknown plan");
  if (!acceptedTerms(b.terms_accepted)) throw new HttpError(400, "Please agree to the Terms of Service and Privacy Policy.");
  // Stop early if this email already has a login, so nobody pays for an account that cannot be created.
  const { data: taken } = await admin().rpc("email_in_use", { p_email: email });
  if (taken === true) throw new HttpError(409, "We could not start signup for that email. If you already have an account, sign in.");

  const stripe = new Stripe(env("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() });
  const customer = await stripe.customers.create({ email, name, metadata: { business, signup: "1" } });
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    currency: "usd",
    customer: customer.id,
    ui_mode: "embedded",
    redirect_on_completion: "never",
    payment_method_types: ["card"],
    billing_address_collection: "required",
    metadata: { signup: "1", email, plan: choice.plan, interval: choice.interval, name, business, terms: TERMS_VERSION, ...(choice.deal ? { deal: choice.deal } : {}) },
  });
  return json({ client_secret: session.client_secret, publishable_key: env("STRIPE_PUBLISHABLE_KEY"), session_id: session.id });
});
