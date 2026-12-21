import assert from "node:assert/strict";
import { test } from "node:test";
import { androidSupportsTapToPay, androidVersionFromUserAgent, canAcceptTapToPayTerms, iosSupportsTapToPay, iosVersionFromUserAgent, isIPhoneUserAgent, tapToPayBlocker, tapToPayDeviceBlocker, tapToPayMessage, tapToPayOffer, tapToPayProductName, tapToPayProgressLabel } from "../src/lib/tapToPay.ts";
import { parseUsAddress } from "../src/lib/usAddress.ts";
import { terminalLocationNeedsUpdate, terminalPaymentIntentKey } from "../supabase/functions/_shared/terminalLocation.ts";

test("Tap to Pay is offered on Android, and on iOS only when the entitlement is in the build", () => {
  assert.equal(tapToPayOffer("web", false), "hidden");
  assert.equal(tapToPayOffer("web", true), "hidden");
  assert.equal(tapToPayOffer("android", true), "ready");
  assert.equal(tapToPayOffer("ios", true), "hidden");
  assert.equal(tapToPayOffer("ios", true, true), "ready");
  assert.equal(tapToPayOffer("android", false), "hidden");
  assert.equal(tapToPayOffer("ios", false), "hidden");
});

test("Tap to Pay errors are plain language", () => {
  assert.equal(tapToPayMessage("User canceled the payment"), "Tap to Pay was canceled.");
  assert.equal(tapToPayMessage("NFC is disabled"), "Turn on NFC in your phone settings, then try again.");
  assert.equal(tapToPayMessage("Device does not support Tap to Pay"), "This phone can't take Tap to Pay.");
  assert.equal(tapToPayMessage("Bluetooth is disabled"), "Turn on Bluetooth, then try again.");
  assert.equal(tapToPayMessage(""), "Tap to Pay didn't go through. Try again, or use the QR code.");
  assert.equal(tapToPayMessage("PaymentCardReaderError.osVersionNotSupported"), "Update this iPhone to the latest iOS version to use Tap to Pay on iPhone.");
});

test("only owners and managers accept Tap to Pay terms, and progress copy names the product", () => {
  assert.equal(canAcceptTapToPayTerms("Owner"), true);
  assert.equal(canAcceptTapToPayTerms("Manager"), true);
  assert.equal(canAcceptTapToPayTerms("Office"), false);
  assert.equal(canAcceptTapToPayTerms("Technician"), false);
  assert.equal(tapToPayProductName("ios"), "Tap to Pay on iPhone");
  assert.equal(tapToPayProductName("android"), "Tap to Pay");
  assert.match(tapToPayProgressLabel(0.42, "ios"), /Configuring Tap to Pay on iPhone \(42%\)/);
  assert.match(tapToPayProgressLabel(null, "ios"), /Configuring Tap to Pay on iPhone/);
});

test("iOS 18 or later on an iPhone can offer Tap to Pay, and a missing Stripe address cannot", () => {
  assert.equal(iosSupportsTapToPay(iosVersionFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X)")), false);
  assert.equal(iosSupportsTapToPay(iosVersionFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")), true);
  assert.equal(iosSupportsTapToPay(iosVersionFromUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)")), true);
  assert.equal(iosVersionFromUserAgent("Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X)"), null);
  assert.equal(isIPhoneUserAgent("Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X)"), false);
  assert.equal(iosVersionFromUserAgent("Mozilla/5.0 (Linux; Android 16)"), null);
  assert.equal(tapToPayBlocker({ stripeConnected: false, address: "123 Main St, Roseville, CA 95678" }), "Connect Stripe before taking Tap to Pay.");
  assert.match(tapToPayBlocker({ stripeConnected: true, address: "Roseville" }) ?? "", /street, city, state, and ZIP/);
  assert.equal(tapToPayBlocker({ stripeConnected: true, address: "123 Main St, Roseville, CA 95678" }), null);
});

test("Android Tap to Pay needs Android 13 and NFC", () => {
  assert.equal(androidVersionFromUserAgent("Mozilla/5.0 (Linux; Android 12; Pixel 6)"), 12);
  assert.equal(androidSupportsTapToPay(12), false);
  assert.equal(androidSupportsTapToPay(13), true);
  assert.equal(tapToPayDeviceBlocker({ platform: "android", userAgent: "Mozilla/5.0 (Linux; Android 12)", hasNfc: true }), "This phone needs Android 13 or later for Tap to Pay.");
  assert.equal(tapToPayDeviceBlocker({ platform: "android", userAgent: "Mozilla/5.0 (Linux; Android 14)", hasNfc: false }), "This phone can't take Tap to Pay.");
  assert.equal(tapToPayDeviceBlocker({ platform: "android", userAgent: "Mozilla/5.0 (Linux; Android 14)", hasNfc: true }), null);
  assert.equal(tapToPayDeviceBlocker({ platform: "ios", userAgent: "Mozilla/5.0 (iPad; CPU OS 18_4 like Mac OS X)" }), "Tap to Pay on iPhone works on iPhone, not iPad.");
});

test("a street, city, state, and ZIP is the address Tap to Pay can store", () => {
  assert.deepEqual(parseUsAddress("123 Main St, Roseville, CA 95678"), {
    line1: "123 Main St", city: "Roseville", state: "CA", postal_code: "95678", country: "US",
  });
  assert.equal(parseUsAddress("Roseville"), null);
  assert.equal(parseUsAddress(""), null);
});

test("a Terminal location is updated when the business name or address changes", () => {
  const address = parseUsAddress("123 Main St, Roseville, CA 95678")!;
  assert.equal(terminalLocationNeedsUpdate({ display_name: "Acme", address }, "Acme", address), false);
  assert.equal(terminalLocationNeedsUpdate({ display_name: "Old", address }, "Acme", address), true);
  assert.equal(terminalLocationNeedsUpdate({ display_name: "Acme", address: { ...address, city: "Sacramento" } }, "Acme", address), true);
  assert.equal(terminalPaymentIntentKey("inv_1", 2500), "ttp-inv_1-2500");
});
