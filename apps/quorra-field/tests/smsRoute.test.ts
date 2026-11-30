import assert from "node:assert/strict";
import { test } from "node:test";
import { isE164, quoFailureReason, selectSmsProvider, toE164 } from "../supabase/functions/_shared/smsRoute.ts";
import { decryptApiKey, encryptApiKey } from "../supabase/functions/_shared/quoCrypto.ts";

test("automated texts use Quo when it is connected and the shared number when it is not", () => {
  assert.equal(selectSmsProvider("auto", { connected: true }), "quo");
  assert.equal(selectSmsProvider("auto", { connected: false }), "twilio");
});

test("a person who picked From Quo is not quietly sent from the shared number", () => {
  assert.equal(selectSmsProvider("quo", { connected: true }), "quo");
  assert.equal(selectSmsProvider("quo", { connected: false }), "unavailable");
});

test("account alerts stay on the shared number even when Quo is connected", () => {
  assert.equal(selectSmsProvider("twilio", { connected: true }), "twilio");
  assert.equal(selectSmsProvider("twilio", { connected: false }), "twilio");
});

test("phone numbers used for Quo are E.164", () => {
  assert.equal(toE164("(916) 555-0100"), "+19165550100");
  assert.equal(toE164("19165550100"), "+19165550100");
  assert.equal(toE164("+447911123456"), "+447911123456");
  assert.equal(isE164("+19165550100"), true);
  assert.equal(isE164("9165550100"), false);
  assert.equal(isE164("+0123"), false);
});

test("the stored Quo key round-trips and does not keep the key in plaintext", async () => {
  const secret = "test-secret-at-least-16";
  const apiKey = "quo_live_example_key_123";
  const packed = await encryptApiKey(apiKey, secret);
  assert.equal(packed.includes(apiKey), false);
  assert.equal(await decryptApiKey(packed, secret), apiKey);
  const again = await encryptApiKey(apiKey, secret);
  assert.notEqual(packed, again);
  await assert.rejects(() => decryptApiKey(packed, "a-different-secret-value"));
});
test("a Quo STOP response is surfaced as an opt-out, and other errors are not", () => {
  const stop = quoFailureReason(400, JSON.stringify({ message: "User has opted out of receiving messages", title: "User Opted Out", docs: "https://quo.com/docs" }));
  assert.equal(stop.optedOut, true);
  assert.match(stop.reason, /STOP/);
  assert.match(stop.reason, /START/);

  const prose = quoFailureReason(400, JSON.stringify({ message: "User has opted out of receiving messages", title: "Bad Request" }));
  assert.equal(prose.optedOut, true);

  const a2p = quoFailureReason(400, JSON.stringify({ message: "The organization is not approved for A2P", title: "A2P Registration Not Approved" }));
  assert.equal(a2p.optedOut, false);
  assert.match(a2p.reason, /A2P/);

  const other = quoFailureReason(400, JSON.stringify({ message: "The input was invalid", title: "Bad Request" }));
  assert.equal(other.optedOut, false);
  assert.match(other.reason, /The input was invalid/);
});
