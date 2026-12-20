import { useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Icon } from "./ui";
import { parseUsAddress } from "../lib/usAddress";
import { androidSupportsTapToPay, androidVersionFromUserAgent, iosSupportsTapToPay, iosVersionFromUserAgent, isIPhoneUserAgent } from "../lib/tapToPay";
import { phoneHasNfc, presentHowToTap, requestTapToPayLocation } from "../lib/terminalPay";

const REVIEWED_KEY = "qd-tap-to-pay-reviewed";

export function tapToPayReviewed(): boolean {
  try { return localStorage.getItem(REVIEWED_KEY) === "1"; } catch { return false; }
}

function rememberReviewed() {
  try { localStorage.setItem(REVIEWED_KEY, "1"); } catch { /* ignore */ }
}

/**
 * In-app education and readiness for Tap to Pay.
 * iPhone: Apple's How to Tap overlay when the OS can show it, otherwise this fallback.
 * Android: Android 13+, NFC, Stripe, address, and location.
 */
export function TapToPayOnboarding({
  stripeConnected,
  address,
  canTakePayment,
  onStart,
}: {
  stripeConnected: boolean;
  address?: string | null;
  canTakePayment: boolean;
  onStart(): void;
}) {
  const platform = Capacitor.getPlatform();
  const ios = platform === "ios";
  const [step, setStep] = useState(0);
  const [location, setLocation] = useState<"unknown" | "ready" | "blocked">("unknown");
  const [reviewed, setReviewed] = useState(tapToPayReviewed);
  const [locBusy, setLocBusy] = useState(false);
  const [nfc, setNfc] = useState<"unknown" | "ready" | "missing">("unknown");
  const [howToTap, setHowToTap] = useState<"idle" | "shown" | "fallback">("idle");
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const version = iosVersionFromUserAgent(ua);
  const iosOk = ios && isIPhoneUserAgent(ua) && iosSupportsTapToPay(version);
  const androidOk = androidSupportsTapToPay(androidVersionFromUserAgent(ua));
  const addressOk = Boolean(parseUsAddress(address));
  const checks = ios ? [
    { label: "iPhone XS or newer", ok: reviewed, detail: "Confirm this when you review the steps. Dispatch cannot see the phone model." },
    { label: "iOS 18 or later", ok: iosOk, detail: version ? `This phone is on iOS ${version.major}.${version.minor}.` : "Open this screen in the iPhone app to check the version." },
    { label: "Stripe connected", ok: stripeConnected, detail: "Connect Stripe under Integrations. Card payments go to your bank." },
    { label: "Business address", ok: addressOk, detail: "Settings needs a street, city, state, and ZIP." },
    { label: "Location allowed", ok: location === "ready", detail: "Tap to Pay on iPhone asks for location before the reader starts." },
  ] : [
    { label: "Android 13 or later", ok: androidOk, detail: androidVersionFromUserAgent(ua) != null ? `This phone is on Android ${androidVersionFromUserAgent(ua)}.` : "Open this screen in the Android app to check the version." },
    { label: "NFC", ok: nfc === "ready", detail: nfc === "missing" ? "This phone has no NFC, so it cannot take a tap." : "Tap to Pay needs NFC turned on." },
    { label: "Stripe connected", ok: stripeConnected, detail: "Connect Stripe under Integrations. Card payments go to your bank." },
    { label: "Business address", ok: addressOk, detail: "Settings needs a street, city, state, and ZIP." },
    { label: "Location allowed", ok: location === "ready", detail: "Tap to Pay asks for location before the reader starts." },
  ];
  const ready = checks.every((c) => c.ok) && reviewed;

  async function allowLocation() {
    setLocBusy(true);
    try {
      await requestTapToPayLocation();
      setLocation("ready");
    } catch {
      setLocation("blocked");
    } finally {
      setLocBusy(false);
    }
  }

  async function checkNfc() {
    const has = await phoneHasNfc();
    setNfc(has === false ? "missing" : "ready");
  }

  async function showEducation() {
    if (!ios) { setHowToTap("fallback"); return; }
    const presented = await presentHowToTap();
    setHowToTap(presented ? "shown" : "fallback");
  }

  const title = ios ? "Tap to Pay on iPhone" : "Tap to Pay";

  return (
    <div className="stack">
      <div className="small muted">Step {step + 1} of 4</div>
      {step === 0 && (
        <>
          <h2 style={{ fontSize: 20 }}>{title}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {ios
              ? "Take a contactless card on this iPhone. The customer holds their card, or their own phone, near the top of yours. No extra card reader. The money goes to the Stripe account you connect for your business."
              : "Take a contactless card on this Android phone. The customer holds their card, or their own phone, on the back of yours. No extra card reader. The money goes to the Stripe account you connect for your business."}
          </p>
        </>
      )}
      {step === 1 && (
        <>
          <h2 style={{ fontSize: 20 }}>How a customer pays</h2>
          <ol className="muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8 }}>
            <li>Open the invoice and choose Card.</li>
            <li>Choose {ios ? "Tap to Pay on iPhone" : "Tap to Pay"}.</li>
            <li>{ios ? "Have the customer hold their card on the top of this iPhone until it pays." : "Have the customer hold their card on the back of this phone until it pays."}</li>
          </ol>
          <p className="small muted" style={{ margin: 0 }}>The QR code is still there if this phone cannot take the tap.</p>
          {ios && (
            <button className="btn block" type="button" onClick={() => void showEducation()}>
              {howToTap === "shown" ? "How to Tap shown" : "Show Apple's How to Tap guide"}
            </button>
          )}
          {howToTap === "fallback" && ios && <p className="small muted" style={{ margin: 0 }}>This iPhone cannot show Apple's guide right now. Use the steps above.</p>}
        </>
      )}
      {step === 2 && (
        <>
          <h2 style={{ fontSize: 20 }}>{ios ? "Is this iPhone ready?" : "Is this phone ready?"}</h2>
          <div className="card flush">
            <div className="list">
              {checks.map((c) => (
                <div key={c.label} className="list-item" style={{ alignItems: "flex-start" }}>
                  <div className="grow">
                    <div className="title">{c.label}</div>
                    <div className="small muted">{c.detail}</div>
                  </div>
                  <span className={`badge ${c.ok ? "good" : ""}`}>{c.ok ? "Ready" : "Needed"}</span>
                </div>
              ))}
            </div>
          </div>
          {!ios && <button className="btn block" type="button" onClick={() => void checkNfc()}>{nfc === "ready" ? "NFC ready" : "Check NFC"}</button>}
          <button className="btn block" type="button" disabled={locBusy} onClick={() => void allowLocation()}>
            {locBusy ? "Asking..." : location === "ready" ? "Location allowed" : "Allow location"}
          </button>
          {location === "blocked" && <div className="error-banner" style={{ margin: 0 }}>Allow location for Dispatch in {ios ? "iPhone" : "Android"} Settings, then come back.</div>}
          <label className="check-row">
            <input type="checkbox" checked={reviewed} onChange={(e) => { setReviewed(e.target.checked); if (e.target.checked) rememberReviewed(); else try { localStorage.removeItem(REVIEWED_KEY); } catch { /* ignore */ } }} />
            I have reviewed how {title} works
          </label>
        </>
      )}
      {step === 3 && (
        <>
          <h2 style={{ fontSize: 20 }}>Ready to take a payment</h2>
          {!ready && <div className="notice">Finish the checklist on the previous step before taking a payment.</div>}
          {ready && canTakePayment && <p className="muted" style={{ margin: 0 }}>This phone can take Tap to Pay for the invoice you have open.</p>}
          <p className="small muted" style={{ margin: 0 }}>Questions: support@quorrait.com</p>
        </>
      )}
      <div className="row" style={{ gap: 8 }}>
        {step > 0 && <button className="btn" type="button" onClick={() => setStep((n) => n - 1)}>Back</button>}
        {step < 3 && <button className="btn primary grow" type="button" onClick={() => { if (step === 1) void showEducation(); if (step === 0 && !ios) void checkNfc(); setStep((n) => n + 1); }}>Next</button>}
        {step === 3 && canTakePayment && (
          <button className="btn primary grow" type="button" disabled={!ready} onClick={() => { rememberReviewed(); onStart(); }}>{Icon.card} Take the payment</button>
        )}
      </div>
    </div>
  );
}
