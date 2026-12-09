import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  businessStripeAccountUpdate,
  cardPaymentsActive,
  connectIdempotencyKey,
  createStandardConnectedAccount,
  isStripeIdempotencyError,
  messageFromStripeBody,
  nonceIdempotencyKey,
  standardConnectedAccountBody,
  standardStyleMismatch,
  StripeCallError,
  V2_CARD_PAYMENTS_EVENT,
} from "../supabase/functions/_shared/connectAccount.ts";
import {
  brandingChanged,
  brandingFileId,
  brandingSettingsRejected,
  fileIdToSend,
  checkoutBrandFromAccount,
  checkoutBrandingSettings,
  CHECKOUT_BACKGROUND,
  createBrandedCheckout,
  cssHex,
  decodeBrandFiles,
  encodeBrandFiles,
  explicitAccent,
  fitIcon,
  fitLogo,
  jpegSize,
  readPng,
  STRIPE_BRANDING_VERSION,
  syncContractorBranding,
  v1BrandingForm,
  v2BrandingNeedsV1,
  v2MerchantBrandingBody,
  writePng,
} from "../supabase/functions/_shared/connectBranding.ts";
import {
  authUserIsMissing,
  isGoneAccountWrite,
  promoFailureDetail,
  promoFixAfterRepeatTrial,
  promoFixPatch,
  REPEAT_TRIAL_PROMO_DETAIL,
  retryOnce,
  subscriptionDeletedIsDone,
} from "../supabase/functions/_shared/promoRecovery.ts";
import { staleConnectedAccount, STRIPE_ACCOUNT_CLIENT_MESSAGE, stripeFailure } from "../supabase/functions/_shared/stripeError.ts";

const v1Rejection = "Stripe no longer recommends Accounts v1 for new Connect integrations. Use the Accounts v2 API instead.";

test("a new contractor account is a full-dashboard v2 account with Stripe fees, Stripe losses, and card payments", () => {
  const body = standardConnectedAccountBody({ email: "ada@example.com", name: "Ada Heating" });
  assert.equal(body.dashboard, "full");
  assert.equal((body.defaults as { responsibilities: { fees_collector: string; losses_collector: string } }).responsibilities.fees_collector, "stripe");
  assert.equal((body.defaults as { responsibilities: { losses_collector: string } }).responsibilities.losses_collector, "stripe");
  const merchant = (body.configuration as { merchant: { capabilities: { card_payments: { requested: boolean } } } }).merchant;
  assert.equal(merchant.capabilities.card_payments.requested, true);
  assert.equal("customer" in (body.configuration as object), false);
  assert.equal("type" in body, false);
  assert.equal(JSON.stringify(body).includes("application_fee"), false);
  assert.equal(JSON.stringify(body).includes("standard"), false);
  assert.equal(standardStyleMismatch({
    id: "acct_123",
    dashboard: "full",
    defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    configuration: { merchant: { capabilities: { card_payments: { status: "pending" } } } },
  }), null);
});

test("card payments are active for an existing v1 account or a v2 capability", () => {
  assert.equal(cardPaymentsActive({ charges_enabled: true }), true);
  assert.equal(cardPaymentsActive({ charges_enabled: false, capabilities: { card_payments: "active" } }), true);
  assert.equal(cardPaymentsActive({
    charges_enabled: false,
    configuration: { merchant: { capabilities: { card_payments: { status: "active" } } } },
  }), true);
  assert.equal(cardPaymentsActive({ charges_enabled: false, capabilities: { card_payments: "pending" } }), false);
  assert.equal(cardPaymentsActive(null), false);
  assert.equal(V2_CARD_PAYMENTS_EVENT, "v2.core.account[configuration.merchant].capability_status_updated");
});

test("Stripe's own error is the message the caller sees", () => {
  const sdk = stripeFailure({
    type: "StripeInvalidRequestError",
    statusCode: 400,
    message: v1Rejection,
    raw: { message: v1Rejection },
  });
  assert.equal(sdk?.status, 400);
  assert.equal(sdk?.message, v1Rejection);
  assert.equal(stripeFailure(new Error("database down")), null);
  const api = messageFromStripeBody({ error: { message: v1Rejection } }, 400);
  assert.equal(api.status, 400);
  assert.equal(api.message, v1Rejection);
  assert.equal(messageFromStripeBody({}, 500).status, 502);
  const declined = stripeFailure({
    type: "StripeCardError",
    statusCode: 402,
    message: "Your card was declined.",
    raw: { message: "Your card was declined." },
  });
  assert.equal(declined?.status, 402);
  assert.equal(declined?.message, "Your card was declined.");
});

const keyLeak = "The provided key 'sk_test_*********************************************************************************************abcd' does not have access to account 'acct_123' (or that account does not exist). Application access may have been revoked.";

test("a key fragment or an account-access error is not returned to the browser", () => {
  const denied = stripeFailure({
    type: "StripeInvalidRequestError",
    code: "account_invalid",
    statusCode: 403,
    message: keyLeak,
    raw: { message: keyLeak, code: "account_invalid" },
  });
  assert.equal(denied?.status, 403);
  assert.equal(denied?.message, STRIPE_ACCOUNT_CLIENT_MESSAGE);
  assert.equal(denied?.message.includes("sk_"), false);
  assert.equal(denied?.message.includes("acct_"), false);

  const masked = stripeFailure({
    type: "StripePermissionError",
    statusCode: 403,
    message: "The provided key 'sk_…wxyz' does not have access to account 'acct_live'.",
    raw: { message: "The provided key 'sk_…wxyz' does not have access to account 'acct_live'." },
  });
  assert.equal(masked?.message, STRIPE_ACCOUNT_CLIENT_MESSAGE);

  const missing = stripeFailure({
    type: "StripeInvalidRequestError",
    statusCode: 404,
    message: "No such account: 'acct_123'",
    raw: { code: "resource_missing", message: "No such account: 'acct_123'" },
  });
  assert.equal(missing?.message, STRIPE_ACCOUNT_CLIENT_MESSAGE);
  assert.equal(messageFromStripeBody({ error: { message: keyLeak } }, 403).message, STRIPE_ACCOUNT_CLIENT_MESSAGE);
});

async function sha16(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

test("a missing or inaccessible connected account is replaced, and the old idempotency key is not reused", async () => {
  assert.equal(staleConnectedAccount({ code: "account_invalid", message: keyLeak, raw: { message: keyLeak } }), true);
  assert.equal(staleConnectedAccount({ code: "resource_missing", message: "No such account: 'acct_123'" }), true);
  assert.equal(staleConnectedAccount({ raw: { code: "resource_missing", message: "No such checkout.session: cs_missing" } }), false);
  assert.equal(staleConnectedAccount({ type: "StripeCardError", message: "Your card was declined." }), false);
  assert.equal(staleConnectedAccount(new Error("network down")), false);
  assert.equal(staleConnectedAccount(null), false);

  const input = { email: "ada@example.com", name: "Ada Heating" };
  const body = standardConnectedAccountBody(input);
  assert.equal((body.identity as { country: string }).country, "us");
  assert.equal(body.contact_email, "ada@example.com");
  assert.equal(body.display_name, "Ada Heating");
  const hash = await sha16(JSON.stringify(body));
  const key = await connectIdempotencyKey("owner-1", input, null);
  assert.equal(key, `connect-owner-1-${hash}`);
  assert.notEqual(key, "connect-owner-1");
  assert.equal(await connectIdempotencyKey("owner-1", { email: "  ada@example.com ", name: " Ada Heating " }, null), key);
  assert.notEqual(await connectIdempotencyKey("owner-1", { email: "ada@example.com", name: "Ada Cooling" }, null), key);
  assert.notEqual(await connectIdempotencyKey("owner-1", { email: "other@example.com", name: "Ada Heating" }, null), key);
  assert.notEqual(await connectIdempotencyKey("owner-2", input, null), key);

  const replaced = await connectIdempotencyKey("owner-1", input, "acct_old");
  assert.equal(replaced, `${key}-replace-acct_old`);
  assert.notEqual(replaced, key);
  assert.notEqual(replaced, "connect-owner-1-replace-acct_old");
  assert.notEqual(await connectIdempotencyKey("owner-1", input, "acct_other"), replaced);
  const cleared = await connectIdempotencyKey("owner-1", input, null);
  assert.equal(cleared, key);
  assert.notEqual(cleared, replaced);

  assert.deepEqual(businessStripeAccountUpdate("acct_new", false), { stripe_account_id: "acct_new" });
  assert.deepEqual(businessStripeAccountUpdate("acct_new", true), {
    stripe_account_id: "acct_new",
    stripe_connected: false,
    terminal_location_id: null,
  });
});

const parameterMismatch = {
  error: {
    type: "idempotency_error",
    message: "Keys for idempotent requests can only be used with the same parameters they were first used with. Try using a key other than 'connect-owner-1'.",
  },
};

const createdAccount = {
  id: "acct_new",
  dashboard: "full",
  defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
  configuration: { merchant: { capabilities: { card_payments: { status: "pending" } } } },
};

test("an idempotency conflict is retried once with a new key, and other Stripe errors are not", async () => {
  assert.equal(isStripeIdempotencyError(parameterMismatch), true);
  assert.equal(isStripeIdempotencyError({ error: { code: "idempotency_key_in_use", type: "idempotency_error", message: "in progress" } }), true);
  assert.equal(isStripeIdempotencyError({ type: "StripeIdempotencyError", raw: { type: "idempotency_error" }, message: "Keys for idempotent requests can only be used with the same parameters they were first used with." }), true);
  assert.equal(isStripeIdempotencyError({ type: "StripeInvalidRequestError", message: "No such account: 'acct_123'" }), false);
  assert.equal(isStripeIdempotencyError(null), false);

  const nonce = nonceIdempotencyKey("connect-owner-1-abc");
  assert.match(nonce, /^connect-owner-1-abc-n-[0-9a-f]+$/);
  assert.notEqual(nonceIdempotencyKey("connect-owner-1-abc"), nonce);

  const original = globalThis.fetch;
  const input = { email: "ada@example.com", name: "Ada Heating", idempotencyKey: "connect-owner-1-abc" };
  try {
    const keys: string[] = [];
    globalThis.fetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("Stripe-Version"), "2026-10-28.endive");
      keys.push(headers.get("Idempotency-Key") || "");
      const conflict = keys.length === 1;
      return new Response(JSON.stringify(conflict ? parameterMismatch : createdAccount), { status: conflict ? 400 : 200 });
    };
    const created = await createStandardConnectedAccount("sk_test", input);
    assert.equal(created.id, "acct_new");
    assert.equal(keys.length, 2);
    assert.equal(keys[0], "connect-owner-1-abc");
    assert.match(keys[1], /^connect-owner-1-abc-n-[0-9a-f]+$/);

    let inUse = 0;
    globalThis.fetch = async (_url, init) => {
      inUse += 1;
      assert.equal(new Headers(init?.headers).get("Stripe-Version"), "2026-10-28.endive");
      if (inUse === 1) {
        return new Response(JSON.stringify({
          error: { code: "idempotency_key_in_use", type: "idempotency_error", message: "There is currently another in-progress request using this Idempotency Key." },
        }), { status: 409 });
      }
      return new Response(JSON.stringify(createdAccount), { status: 200 });
    };
    assert.equal((await createStandardConnectedAccount("sk_test", input)).id, "acct_new");
    assert.equal(inUse, 2);

    let other = 0;
    globalThis.fetch = async () => {
      other += 1;
      return new Response(JSON.stringify({ error: { type: "invalid_request_error", message: "Invalid email." } }), { status: 400 });
    };
    await assert.rejects(
      () => createStandardConnectedAccount("sk_test", input),
      (err: unknown) => err instanceof StripeCallError && err.message === "Invalid email.",
    );
    assert.equal(other, 1);

    let again = 0;
    globalThis.fetch = async () => {
      again += 1;
      return new Response(JSON.stringify(parameterMismatch), { status: 400 });
    };
    await assert.rejects(
      () => createStandardConnectedAccount("sk_test", input),
      (err: unknown) => err instanceof StripeCallError && /same parameters/i.test(err.message),
    );
    assert.equal(again, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test("a repeat trial that ends before the promo is scheduled is flagged and not repriced", () => {
  const open = { wasTrialing: true, promoSchedule: "pending", statusAfter: "active", promoScheduleAfter: "pending", fix: null };
  assert.deepEqual(promoFixAfterRepeatTrial(open), { needed: true, detail: REPEAT_TRIAL_PROMO_DETAIL });
  assert.equal(promoFixAfterRepeatTrial({ ...open, statusAfter: "past_due" })?.detail, REPEAT_TRIAL_PROMO_DETAIL);
  assert.equal(promoFixAfterRepeatTrial({ ...open, wasTrialing: false }), null);
  assert.equal(promoFixAfterRepeatTrial({ ...open, promoSchedule: "ready" }), null);
  assert.equal(promoFixAfterRepeatTrial({ ...open, statusAfter: "trialing" }), null);
  assert.equal(promoFixAfterRepeatTrial({ ...open, promoScheduleAfter: "ready" }), null);
  const stripeFix = { needed: true, detail: "No such coupon: DISPATCH_LAUNCH_50_3MO" };
  assert.deepEqual(promoFixAfterRepeatTrial({ ...open, fix: stripeFix }), stripeFix);
  assert.deepEqual(promoFixAfterRepeatTrial({ ...open, statusAfter: "trialing", fix: { needed: false, detail: "" } }), { needed: false, detail: "" });
  assert.deepEqual(promoFixPatch({ needed: true, detail: REPEAT_TRIAL_PROMO_DETAIL }), {
    promo_fix_needed: true,
    promo_fix_detail: REPEAT_TRIAL_PROMO_DETAIL,
  });
});

test("invoice checkout stays a direct charge on the contractor account with no application fee", () => {
  for (const file of ["portal-pay/index.ts", "create-checkout/index.ts"]) {
    const src = readFileSync(new URL(`../supabase/functions/${file}`, import.meta.url), "utf8");
    assert.match(src, /stripeAccount:\s*(?:biz\.stripe_account_id|account)/);
    assert.equal(src.includes("application_fee"), false);
  }
});

test("the promo schedule is tried a second time, then kept as a Hub flag", async () => {
  let calls = 0;
  const failed = await retryOnce(async () => {
    calls += 1;
    throw Object.assign(new Error("nope"), { raw: { message: "No such coupon: DISPATCH_LAUNCH_50_3MO" } });
  });
  assert.equal(failed.ok, false);
  assert.equal(calls, 2);
  if (!failed.ok) {
    assert.match(promoFailureDetail(failed.error), /DISPATCH_LAUNCH_50_3MO/);
    assert.deepEqual(promoFixPatch({ needed: true, detail: promoFailureDetail(failed.error) }), {
      promo_fix_needed: true,
      promo_fix_detail: "No such coupon: DISPATCH_LAUNCH_50_3MO",
    });
  }
  let second = 0;
  const recovered = await retryOnce(async () => {
    second += 1;
    if (second === 1) throw new Error("once");
    return "ready";
  });
  assert.equal(recovered.ok, true);
  if (recovered.ok) assert.equal(recovered.value, "ready");
  assert.deepEqual(promoFixPatch({ needed: false, detail: "" }), { promo_fix_needed: false, promo_fix_detail: null });
  assert.equal(promoFixPatch(null), null);
});

test("a new connected account stores the business name and no logo, icon, or colors", () => {
  const body = standardConnectedAccountBody({ email: "ada@example.com", name: "Ada Heating" });
  assert.equal(body.display_name, "Ada Heating");
  const raw = JSON.stringify(body);
  assert.equal(raw.includes("branding"), false);
  assert.equal(raw.includes("primary_color"), false);
  assert.equal(raw.includes("secondary_color"), false);
  assert.equal(raw.includes("logo"), false);
  assert.equal(raw.includes("icon"), false);
});

test("the accent is a color the contractor saved, never a built-in default", () => {
  assert.equal(explicitAccent({}), null);
  assert.equal(explicitAccent({ doc_settings: {} }), null);
  assert.equal(explicitAccent({ doc_settings: { accent: "navy" } }), null);
  assert.equal(cssHex("#abc"), "#AABBCC");
  assert.equal(explicitAccent({ doc_settings: { accent: "#0F2742" } }), "#0F2742");
  assert.equal(explicitAccent({ email_templates: { _style: { accent: "#EA580C" } } }), "#EA580C");
  assert.equal(explicitAccent({ doc_settings: { accent: "" }, lead_form: { accent: "#123456" } }), "#123456");
  assert.equal(explicitAccent({
    doc_settings: { accent: "#112233" },
    email_templates: { _style: { accent: "#445566" } },
    lead_form: { accent: "#778899" },
  }), "#112233");
  const before = { logo: "data:image/png;base64,aa", doc_settings: { accent: "#112233" } };
  assert.equal(brandingChanged(before, { ...before, logo: "data:image/png;base64,bb" }), true);
  assert.equal(brandingChanged(before, { ...before, doc_settings: { accent: "#445566" } }), true);
  assert.equal(brandingChanged(before, { ...before, doc_settings: { accent: "#112233", footer: "Thanks" } }), false);
});

test("branding updates use Accounts v2 merchant branding, and v1 settings when v2 cannot", () => {
  assert.equal(STRIPE_BRANDING_VERSION, "2026-11-18.endive");
  const body = v2MerchantBrandingBody({
    icon: "file_icon",
    logo: "file_logo",
    color: "#112233",
    metadata: { dispatch_branding: "abc" },
  });
  assert.deepEqual(body.configuration, {
    merchant: { branding: { icon: "file_icon", logo: "file_logo", primary_color: "#112233", secondary_color: CHECKOUT_BACKGROUND } },
  });
  assert.equal(JSON.stringify(body).includes("business_profile"), false);
  assert.equal(JSON.stringify(body).includes("statement_descriptor"), false);
  assert.deepEqual(body.include, ["configuration.merchant"]);
  const bare = v2MerchantBrandingBody({ logo: "file_logo", color: null, metadata: {} });
  assert.deepEqual((bare.configuration as { merchant: { branding: object } }).merchant.branding, { logo: "file_logo" });
  const form = v1BrandingForm({ icon: "file_icon", logo: "file_logo", color: "#112233", metadata: { dispatch_branding: "abc" } });
  assert.equal(form.get("settings[branding][icon]"), "file_icon");
  assert.equal(form.get("settings[branding][logo]"), "file_logo");
  assert.equal(form.get("settings[branding][primary_color]"), "#112233");
  assert.equal(form.get("settings[branding][secondary_color]"), CHECKOUT_BACKGROUND);
  assert.equal(form.has("business_profile[name]"), false);
  assert.equal(form.has("settings[payments][statement_descriptor]"), false);
  assert.equal(form.get("metadata[dispatch_branding]"), "abc");
  assert.equal(v2BrandingNeedsV1(400, { error: { code: "account_not_yet_compatible_with_v2" } }), true);
  assert.equal(v2BrandingNeedsV1(404, {}), true);
  assert.equal(v2BrandingNeedsV1(400, { error: { code: "document_invalid", message: "bad file" } }), false);
  assert.equal(v2BrandingNeedsV1(500, {}), false);
  const missingFile = "Some fields in the request were invalid: 'configuration.merchant.branding.logo: No such file upload: 'file_1UkqkqBo0oBKd2SQ4rS8Dd87''; 'configuration.merchant.branding.icon: No such file upload: 'file_1UkqkpBo0oBKd2SQhzrhtD8''";
  assert.equal(v2BrandingNeedsV1(400, { error: { message: missingFile } }), false);
  assert.equal(v2BrandingNeedsV1(400, { error: { code: "account_not_yet_compatible_with_v2", message: missingFile } }), false);
  assert.equal(decodeBrandFiles(encodeBrandFiles("a".repeat(64), "file_icon", "file_logo", "platform"))?.where, "platform");
  assert.equal(decodeBrandFiles(`${"a".repeat(64)}|file_icon|file_logo`), null);
  assert.equal(decodeBrandFiles("nope"), null);
});

test("a logo is padded to Stripe's 128px minimum and the icon is square", async () => {
  const tiny = { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 128) };
  const icon = fitIcon(tiny);
  assert.equal(icon.width, 128);
  assert.equal(icon.height, 128);
  const center = (63 * 128 + 63) * 4;
  assert.equal(icon.data[center], 255);
  assert.equal(icon.data[center + 1], 127);
  assert.equal(icon.data[center + 2], 127);
  assert.equal(icon.data[center + 3], 255);
  assert.equal(icon.data[3], 255);
  const wide = new Uint8Array(300 * 20 * 4);
  const logo = fitLogo({ width: 300, height: 20, data: wide });
  assert.equal(logo.width, 300);
  assert.equal(logo.height, 128);

  const encoded = await writePng({ width: 2, height: 2, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16) });
  assert.equal(encoded[0], 137);
  let idat = -1;
  for (let i = 8; i + 8 < encoded.length; i++) {
    if (encoded[i] === 73 && encoded[i + 1] === 68 && encoded[i + 2] === 65 && encoded[i + 3] === 84) { idat = i + 4; break; }
  }
  assert.equal(encoded[idat], 0x78);
  const back = await readPng(encoded);
  assert.deepEqual(back && [...back.data], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

  const mark = new Uint8Array(readFileSync(new URL("../public/logo-mark-v2.png", import.meta.url)));
  const image = await readPng(mark);
  assert.ok(image);
  assert.equal(image.width, 393);
  assert.equal(image.height, 400);
  const pixel = (11 * 393 + 176) * 4;
  assert.deepEqual([...image.data.subarray(pixel, pixel + 4)], [242, 132, 66, 205]);
  const squared = fitIcon(image);
  assert.equal(squared.width, squared.height);
  assert.ok(squared.width >= 128);

  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x80, 0x00, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9);
  assert.deepEqual(jpegSize(jpeg), { width: 128, height: 128 });
  assert.equal(jpegSize(Uint8Array.of(1, 2, 3)), null);
});

test("branding sync uploads the contractor logo once and skips when nothing changed", async () => {
  const png = await writePng({ width: 2, height: 2, data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255) });
  const logo = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const calls: { url: string; method: string; headers: Headers; body: string }[] = [];
  let metadata: Record<string, string> = {};
  let attached = { icon: null as string | null, logo: null as string | null };
  let v2Status = 200;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : "";
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
    if (url.includes("/v1/accounts/") && (init?.method ?? "GET") === "GET") {
      return json({ id: "acct_123", metadata, settings: { branding: { icon: attached.icon, logo: attached.logo } } });
    }
    if (url.includes("files.stripe.com")) {
      const head = body.slice(0, 500);
      const scope = headers.get("Stripe-Account") ? "connected" : "platform";
      return json({ id: head.includes("business_icon") ? `file_icon_${scope}` : `file_logo_${scope}` });
    }
    if (url.includes("/v2/core/accounts/")) {
      if (v2Status !== 200) return json({ error: { code: "account_not_yet_compatible_with_v2", message: "not yet" } }, v2Status);
      const parsed = JSON.parse(body) as { metadata?: Record<string, string>; configuration?: { merchant?: { branding?: { icon?: string; logo?: string } } } };
      metadata = { ...metadata, ...(parsed.metadata ?? {}) };
      const branding = parsed.configuration?.merchant?.branding;
      if (branding?.icon) attached.icon = branding.icon;
      if (branding?.logo) attached.logo = branding.logo;
      return json({ id: "acct_123" });
    }
    if (url.includes("/v1/accounts/") && init?.method === "POST") {
      const params = new URLSearchParams(body);
      for (const [key, value] of params) {
        const match = /^metadata\[(.+)\]$/.exec(key);
        if (match) metadata[match[1]] = value;
        if (key === "settings[branding][icon]") attached.icon = value;
        if (key === "settings[branding][logo]") attached.logo = value;
      }
      return json({ id: "acct_123" });
    }
    return json({ error: { message: "unexpected" } }, 500);
  };

  const none = await syncContractorBranding("sk_test_brand", "acct_123", { logo: null, doc_settings: { accent: "#112233" } }, fetchImpl);
  assert.deepEqual(none, { ok: true, status: "no_logo" });
  assert.equal(calls.length, 0);
  const blank = await syncContractorBranding("sk_test_brand", "acct_123", { logo: "  " }, fetchImpl);
  assert.deepEqual(blank, { ok: true, status: "no_logo" });
  const platform = await syncContractorBranding("sk_test_brand", "acct_123", { logo: "https://quorradispatch.com/logo-mark-v2.png" }, fetchImpl);
  assert.deepEqual(platform, { ok: false, status: "error" });
  assert.equal(calls.length, 0);
  assert.deepEqual(await syncContractorBranding("sk_test_brand", "  ", { logo }, fetchImpl), { ok: true, status: "not_connected" });

  const business = { logo, doc_settings: { accent: "#112233" } };
  const first = await syncContractorBranding("sk_test_brand", "acct_123", business, fetchImpl);
  assert.deepEqual(first, { ok: true, status: "updated", via: "v2" });
  const uploads = calls.filter((call) => call.url.includes("files.stripe.com"));
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0].headers.get("Stripe-Account"), null);
  assert.equal(uploads[1].headers.get("Stripe-Account"), null);
  assert.equal(uploads[0].headers.get("Authorization"), "Bearer sk_test_brand");
  assert.equal(uploads[0].headers.get("Idempotency-Key"), null);
  assert.match(uploads[0].body.slice(0, 500), /name="purpose"\r\n\r\nbusiness_icon/);
  assert.match(uploads[1].body.slice(0, 500), /name="purpose"\r\n\r\nbusiness_logo/);
  const v2 = calls.find((call) => call.url.includes("/v2/core/accounts/"));
  assert.ok(v2);
  assert.equal(v2.headers.get("Stripe-Version"), STRIPE_BRANDING_VERSION);
  const sent = JSON.parse(v2.body);
  assert.equal(sent.configuration.merchant.branding.icon, "file_icon_platform");
  assert.equal(sent.configuration.merchant.branding.logo, "file_logo_platform");
  assert.equal(sent.configuration.merchant.branding.primary_color, "#112233");
  assert.equal(sent.configuration.merchant.branding.secondary_color, CHECKOUT_BACKGROUND);
  assert.equal(JSON.stringify(sent).toLowerCase().includes("quorra"), false);
  assert.equal(JSON.stringify(sent).includes("logo-mark"), false);

  const again = await syncContractorBranding("sk_test_brand", "acct_123", business, fetchImpl);
  assert.deepEqual(again, { ok: true, status: "unchanged" });
  assert.equal(calls.filter((call) => call.url.includes("files.stripe.com")).length, 2);

  calls.length = 0;
  const recolored = await syncContractorBranding("sk_test_brand", "acct_123", { logo, doc_settings: { accent: "#445566" } }, fetchImpl);
  assert.deepEqual(recolored, { ok: true, status: "updated", via: "v2" });
  assert.equal(calls.filter((call) => call.url.includes("files.stripe.com")).length, 0);
  const recoloredBody = JSON.parse(calls.find((call) => call.url.includes("/v2/"))!.body);
  assert.equal(recoloredBody.configuration.merchant.branding.primary_color, "#445566");
  assert.equal(recoloredBody.configuration.merchant.branding.secondary_color, CHECKOUT_BACKGROUND);
  assert.equal(recoloredBody.configuration.merchant.branding.icon, undefined);
  assert.equal(recoloredBody.configuration.merchant.branding.logo, undefined);

  metadata = {};
  calls.length = 0;
  v2Status = 400;
  const legacy = await syncContractorBranding("sk_test_brand", "acct_123", business, fetchImpl);
  assert.deepEqual(legacy, { ok: true, status: "updated", via: "v1" });
  const v1 = calls.find((call) => call.url.includes("/v1/accounts/") && call.method === "POST");
  assert.ok(v1);
  assert.equal(v1.headers.get("Stripe-Version"), null);
  const params = new URLSearchParams(v1.body);
  assert.equal(params.get("settings[branding][icon]"), "file_icon_connected");
  assert.equal(params.get("settings[branding][logo]"), "file_logo_connected");
  assert.equal(params.get("settings[branding][primary_color]"), "#112233");
  assert.equal(params.get("settings[branding][secondary_color]"), CHECKOUT_BACKGROUND);
  const connectedUploads = calls.filter((call) => call.url.includes("files.stripe.com") && call.headers.get("Stripe-Account") === "acct_123");
  assert.equal(connectedUploads.length, 2);
  assert.equal(calls.filter((call) => call.url.includes("files.stripe.com") && call.headers.get("Stripe-Account") == null).length, 2);

  calls.length = 0;
  v2Status = 500;
  const failed = await syncContractorBranding("sk_test_brand", "acct_123", { logo, doc_settings: { accent: "#998877" } }, fetchImpl);
  assert.deepEqual(failed, { ok: false, status: "error" });
  assert.equal(calls.some((call) => call.url.includes("/v1/accounts/") && call.method === "POST"), false);
});

test("a color-only sync does not re-send the logo files already on the account", async () => {
  const png = await writePng({ width: 2, height: 2, data: Uint8Array.of(4, 5, 6, 255, 7, 8, 9, 255, 1, 2, 3, 255, 9, 8, 7, 255) });
  const logo = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  let metadata: Record<string, string> = {};
  let attached = { icon: null as string | null, logo: null as string | null };
  let uploads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
    if (url.includes("/v1/accounts/") && (init?.method ?? "GET") === "GET") {
      return json({ id: "acct_1UkpxTBo0oBKd2SQ", metadata, settings: { branding: { icon: attached.icon, logo: attached.logo } } });
    }
    if (url.includes("files.stripe.com")) {
      uploads += 1;
      const raw = init?.body;
      const body = raw instanceof Uint8Array ? new TextDecoder().decode(raw).slice(0, 400) : "";
      return json({ id: body.includes("business_icon") ? "file_icon_live" : "file_logo_live" });
    }
    if (url.includes("/v2/core/accounts/")) {
      const sent = JSON.parse(String(init?.body)) as { metadata?: Record<string, string>; configuration?: { merchant?: { branding?: { icon?: string; logo?: string } } } };
      const branding = sent.configuration?.merchant?.branding ?? {};
      if ((branding.icon && branding.icon === attached.icon) || (branding.logo && branding.logo === attached.logo)) {
        return json({ error: { message: "configuration.merchant.branding.logo: That file is already attached to something else." } }, 400);
      }
      metadata = { ...metadata, ...(sent.metadata ?? {}) };
      if (branding.icon) attached.icon = branding.icon;
      if (branding.logo) attached.logo = branding.logo;
      return json({ id: "acct_1UkpxTBo0oBKd2SQ" });
    }
    return json({ error: { message: "unexpected" } }, 500);
  };
  const first = await syncContractorBranding("sk_test_brand", "acct_1UkpxTBo0oBKd2SQ", { logo, doc_settings: { accent: "#112233" } }, fetchImpl);
  assert.deepEqual(first, { ok: true, status: "updated", via: "v2" });
  assert.equal(uploads, 2);
  const recolored = await syncContractorBranding("sk_test_brand", "acct_1UkpxTBo0oBKd2SQ", { logo, doc_settings: { accent: "#EE5A00" } }, fetchImpl);
  assert.deepEqual(recolored, { ok: true, status: "updated", via: "v2" });
  assert.equal(uploads, 2);
  assert.equal(fileIdToSend("file_logo_live", { icon: "file_icon_live", logo: "file_logo_live" }), undefined);
  assert.equal(fileIdToSend("file_new", { icon: "file_icon_live", logo: "file_logo_live" }), "file_new");
});

test("a missing branding file stays an error and does not stamp the account", async () => {
  const png = await writePng({ width: 2, height: 2, data: Uint8Array.of(9, 8, 7, 255, 6, 5, 4, 255, 3, 2, 1, 255, 0, 0, 0, 255) });
  const logo = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const missing = "Some fields in the request were invalid: 'configuration.merchant.branding.logo: No such file upload: 'file_1UkqkqBo0oBKd2SQ4rS8Dd87''; 'configuration.merchant.branding.icon: No such file upload: 'file_1UkqkpBo0oBKd2SQhzrhtD8''";
  let stored: Record<string, string> = {};
  let posts = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
    if (url.includes("/v1/accounts/") && (init?.method ?? "GET") === "GET") return json({ id: "acct_1UkpxTBo0oBKd2SQ", metadata: stored });
    if (url.includes("files.stripe.com")) return json({ id: "file_platform" });
    if (url.includes("/v2/core/accounts/")) {
      posts += 1;
      return json({ error: { message: missing } }, 400);
    }
    if (init?.method === "POST") {
      posts += 1;
      const body = typeof init.body === "string" ? init.body : "";
      if (body.startsWith("{")) stored = { ...stored, ...(JSON.parse(body).metadata ?? {}) };
      return json({ id: "acct_1UkpxTBo0oBKd2SQ" });
    }
    return json({ error: { message: "unexpected" } }, 500);
  };
  const business = { logo, doc_settings: { accent: "#112233" } };
  const first = await syncContractorBranding("sk_test_brand", "acct_1UkpxTBo0oBKd2SQ", business, fetchImpl);
  assert.deepEqual(first, { ok: false, status: "error" });
  assert.equal(stored.dispatch_branding, undefined);
  assert.equal(posts, 1);
  const second = await syncContractorBranding("sk_test_brand", "acct_1UkpxTBo0oBKd2SQ", business, fetchImpl);
  assert.deepEqual(second, { ok: false, status: "error" });
  assert.equal(posts, 2);
  assert.equal(stored.dispatch_branding, undefined);
});

test("checkout sessions carry the contractor name and button color, and drop branding that Stripe rejects", async () => {
  const settings = checkoutBrandingSettings({
    name: "Ada Heating",
    accent: "#ee5a00",
    icon: "file_icon",
    logo: "file_logo",
  });
  assert.equal(settings?.display_name, "Ada Heating");
  assert.equal(settings?.button_color, "#EE5A00");
  assert.equal(settings?.background_color, CHECKOUT_BACKGROUND);
  assert.deepEqual(settings?.icon, { type: "file", file: "file_icon" });
  assert.deepEqual(settings?.logo, { type: "file", file: "file_logo" });
  assert.equal(checkoutBrandingSettings({}), null);
  assert.equal(brandingFileId("file_abc"), "file_abc");
  assert.equal(brandingFileId({ id: "file_xyz" }), "file_xyz");
  assert.equal(brandingFileId("acct_123"), null);

  const looked = await checkoutBrandFromAccount(
    { name: "Ada Heating", doc_settings: { accent: "#112233" } },
    async () => ({ settings: { branding: { icon: "file_icon", logo: { id: "file_logo" } } } }),
  );
  assert.equal(looked.name, "Ada Heating");
  assert.equal(looked.accent, "#112233");
  assert.equal(looked.icon, "file_icon");
  assert.equal(looked.logo, "file_logo");
  const missed = await checkoutBrandFromAccount({ name: "Ada Heating" }, async () => { throw new Error("down"); });
  assert.equal(missed.name, "Ada Heating");
  assert.equal(missed.icon, null);

  const unknown = Object.assign(new Error("Received unknown parameter: branding_settings"), { raw: { message: "Received unknown parameter: branding_settings" } });
  assert.equal(brandingSettingsRejected(unknown), "drop");
  const missing = Object.assign(new Error("No such file upload: 'file_1'"), { raw: { message: "No such file upload: 'file_1'" } });
  assert.equal(brandingSettingsRejected(missing), "files");
  assert.equal(brandingSettingsRejected(new Error("Your card was declined.")), null);

  const calls: { branding: boolean; files: boolean; key?: string; version?: string }[] = [];
  let mode: "ok" | "files" | "drop" = "ok";
  const created = await createBrandedCheckout(async (input) => {
    calls.push({
      branding: Boolean(input.branding_settings),
      files: Boolean(input.branding_settings && ("icon" in input.branding_settings || "logo" in input.branding_settings)),
      key: input.idempotencyKey,
      version: input.apiVersion,
    });
    if (mode === "drop" && input.branding_settings) throw unknown;
    if (mode === "files" && input.branding_settings && ("icon" in input.branding_settings || "logo" in input.branding_settings)) throw missing;
    return { id: "cs_1" };
  }, { name: "Ada Heating", accent: "#112233", icon: "file_icon", logo: "file_logo" }, "mchk-1");
  assert.equal(created.id, "cs_1");
  assert.equal(calls[0].version, STRIPE_BRANDING_VERSION);
  assert.equal(calls[0].files, true);
  assert.equal(calls.length, 1);

  calls.length = 0;
  mode = "files";
  await createBrandedCheckout(async (input) => {
    calls.push({
      branding: Boolean(input.branding_settings),
      files: Boolean(input.branding_settings && ("icon" in input.branding_settings || "logo" in input.branding_settings)),
      key: input.idempotencyKey,
      version: input.apiVersion,
    });
    if (mode === "files" && input.branding_settings && ("icon" in input.branding_settings || "logo" in input.branding_settings)) throw missing;
    return { id: "cs_2" };
  }, { name: "Ada Heating", accent: "#112233", icon: "file_icon", logo: "file_logo" }, "mchk-2");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].files, false);
  assert.equal(calls[1].branding, true);
  assert.equal((calls[1] as { key?: string }).key, "mchk-2-nofile");

  calls.length = 0;
  mode = "drop";
  await createBrandedCheckout(async (input) => {
    calls.push({
      branding: Boolean(input.branding_settings),
      files: false,
      key: input.idempotencyKey,
      version: input.apiVersion,
    });
    if (input.branding_settings) throw unknown;
    return { id: "cs_3" };
  }, { name: "Ada Heating", accent: "#112233" }, "mchk-3");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].branding, false);
  assert.equal(calls[1].key, "mchk-3-plain");
  assert.equal(calls[1].version, undefined);
});

test("connecting Stripe and saving a logo sync branding without failing the save or the connection", () => {
  const link = readFileSync(new URL("../supabase/functions/stripe-connect-link/index.ts", import.meta.url), "utf8");
  assert.match(link, /syncContractorBranding/);
  assert.match(link, /stripe branding sync failed/);
  const save = readFileSync(new URL("../src/lib/supabaseStore.ts", import.meta.url), "utf8");
  assert.match(save, /invoke\("stripe-connect-branding"/);
  assert.match(save, /stripe branding/);
  const fn = readFileSync(new URL("../supabase/functions/stripe-connect-branding/index.ts", import.meta.url), "utf8");
  assert.match(fn, /action === "backfill"/);
  assert.match(fn, /is_platform_admin/);
  assert.equal(fn.includes("logo-mark"), false);
  for (const file of ["create-checkout/index.ts", "portal-pay/index.ts", "../functions/_shared/membership.ts"]) {
    const src = readFileSync(new URL(`../supabase/functions/${file}`, import.meta.url), "utf8");
    assert.match(src, /createBrandedCheckout/);
    assert.equal(src.includes("statement_descriptor"), false);
    assert.equal(src.includes("business_profile"), file.endsWith("membership.ts"));
  }
});

test("a deleted subscription is finished when the login or the company is already gone", () => {
  assert.equal(subscriptionDeletedIsDone({ userMissing: true, businessMissing: true, subscriptionPresent: false }), true);
  assert.equal(subscriptionDeletedIsDone({ userMissing: true, businessMissing: false, subscriptionPresent: true }), true);
  assert.equal(subscriptionDeletedIsDone({ userMissing: false, businessMissing: true, subscriptionPresent: false }), true);
  assert.equal(subscriptionDeletedIsDone({ userMissing: false, businessMissing: true, subscriptionPresent: true }), false);
  assert.equal(subscriptionDeletedIsDone({ userMissing: false, businessMissing: false, subscriptionPresent: true }), false);
  assert.equal(isGoneAccountWrite({ code: "23503", message: 'insert or update on table "subscriptions" violates foreign key constraint' }), true);
  assert.equal(isGoneAccountWrite({ code: "08006", message: "connection failure" }), false);
  assert.equal(isGoneAccountWrite(new Error("connection failure")), false);
  assert.equal(authUserIsMissing({ status: 404, message: "User not found" }), true);
  assert.equal(authUserIsMissing({ message: "timeout" }), false);
});
