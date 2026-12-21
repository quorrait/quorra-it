import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Icon } from "./ui";
import { parseUsAddress } from "../lib/usAddress";
import {
  TAP_TO_PAY_ADMIN_MESSAGE,
  androidSupportsTapToPay,
  androidVersionFromUserAgent,
  canAcceptTapToPayTerms,
  iosSupportsTapToPay,
  iosVersionFromUserAgent,
  isIPhoneUserAgent,
  rememberTapToPayEducation,
  tapToPayProductName,
} from "../lib/tapToPay";
import { phoneHasNfc, prepareTapToPay, presentHowToTap, requestTapToPayLocation, tapToPayTermsLinked } from "../lib/terminalPay";

const REVIEWED_KEY = "qd-tap-to-pay-reviewed";

export function tapToPayReviewed(): boolean {
  try { return localStorage.getItem(REVIEWED_KEY) === "1"; } catch { return false; }
}

function rememberReviewed() {
  try { localStorage.setItem(REVIEWED_KEY, "1"); } catch { /* ignore */ }
}

type Phase = "intro" | "admin" | "location" | "terms" | "progress" | "educate" | "ready" | "error";

/**
 * Enable Tap to Pay, accept Apple's terms through Stripe Terminal, then show merchant education.
 * Education is shown after terms, and can be opened again later from Settings.
 */
export function TapToPayOnboarding({
  stripeConnected,
  address,
  canTakePayment,
  canAcceptTerms,
  educateOnly,
  onStart,
}: {
  stripeConnected: boolean;
  address?: string | null;
  canTakePayment: boolean;
  canAcceptTerms: boolean;
  educateOnly?: boolean;
  onStart(): void;
}) {
  const platform = Capacitor.getPlatform();
  const ios = platform === "ios";
  const title = tapToPayProductName(platform);
  const [phase, setPhase] = useState<Phase>(educateOnly ? "educate" : "intro");
  const [status, setStatus] = useState(`Initializing ${title}. It will be ready soon.`);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [howToTap, setHowToTap] = useState<"idle" | "shown" | "fallback">("idle");
  const [linked, setLinked] = useState<boolean | null>(ios ? null : true);
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const version = iosVersionFromUserAgent(ua);
  const iosOk = ios && isIPhoneUserAgent(ua) && iosSupportsTapToPay(version);
  const androidOk = androidSupportsTapToPay(androidVersionFromUserAgent(ua));
  const addressOk = Boolean(parseUsAddress(address));
  const deviceOk = ios ? iosOk : androidOk;

  useEffect(() => {
    if (!ios || educateOnly) return;
    void tapToPayTermsLinked().then(setLinked);
  }, [ios, educateOnly]);

  async function showEducation() {
    rememberTapToPayEducation();
    rememberReviewed();
    if (!ios) { setHowToTap("fallback"); return; }
    const presented = await presentHowToTap();
    setHowToTap(presented ? "shown" : "fallback");
  }

  async function startEnable() {
    if (!canAcceptTerms) { setPhase("admin"); return; }
    if (!stripeConnected) { setErr("Connect Stripe before taking Tap to Pay."); setPhase("error"); return; }
    if (!addressOk) { setErr("Set your business address in Settings as street, city, state, and ZIP before using Tap to Pay."); setPhase("error"); return; }
    if (!deviceOk) { setErr(ios ? "This iPhone needs iOS 18 or later for Tap to Pay." : "This phone needs Android 13 or later for Tap to Pay."); setPhase("error"); return; }
    setPhase("location");
  }

  async function allowLocationAndContinue() {
    setErr(null);
    try {
      await requestTapToPayLocation();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Allow location access so Tap to Pay can start, then try again.");
      return;
    }
    if (ios && linked !== true) setPhase("terms");
    else await configure();
  }

  async function configure() {
    setPhase("progress");
    setErr(null);
    setProgress(0);
    setStatus(`Initializing ${title}. It will be ready soon.`);
    try {
      await prepareTapToPay((message, value) => {
        setStatus(message);
        if (typeof value === "number") setProgress(value);
      });
      const nowLinked = ios ? await tapToPayTermsLinked() : true;
      setLinked(nowLinked);
      if (ios && nowLinked === false) {
        setErr("Apple's Tap to Pay on iPhone terms were not accepted. Try again.");
        setPhase("terms");
        return;
      }
      setPhase("educate");
      await showEducation();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Tap to Pay could not be configured.");
      setPhase("error");
    }
  }

  const pct = progress == null ? 8 : Math.max(8, Math.min(100, Math.round(progress * (progress <= 1 ? 100 : 1))));

  return (
    <div className="stack">
      {phase === "intro" && (
        <>
          <h2 style={{ fontSize: 20 }}>{title}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {ios
              ? "Accept contactless cards, Apple Pay, and other digital wallets on this iPhone. No extra card reader. The money goes to the Stripe account you connect for your business."
              : "Accept contactless cards and digital wallets on this Android phone. No extra card reader. The money goes to the Stripe account you connect for your business."}
          </p>
          {!stripeConnected && <div className="notice">Connect Stripe under Integrations before enabling {title}.</div>}
          {stripeConnected && !addressOk && <div className="notice">Set your business address in Settings as street, city, state, and ZIP.</div>}
          {ios && linked === true && <div className="badge good" style={{ alignSelf: "flex-start" }}>Apple's terms are accepted</div>}
          {canAcceptTerms ? (
            <button className="btn primary block" type="button" onClick={() => void startEnable()}>
              {linked === true ? `Configure ${title}` : `Enable ${title}`}
            </button>
          ) : (
            <div className="notice">{TAP_TO_PAY_ADMIN_MESSAGE}</div>
          )}
          <button className="btn block" type="button" onClick={() => { setPhase("educate"); void showEducation(); }}>How to use {title}</button>
        </>
      )}

      {phase === "admin" && (
        <>
          <h2 style={{ fontSize: 20 }}>{title}</h2>
          <div className="notice">{TAP_TO_PAY_ADMIN_MESSAGE}</div>
          <button className="btn block" type="button" onClick={() => { setPhase("educate"); void showEducation(); }}>How to use {title}</button>
        </>
      )}

      {phase === "location" && (
        <>
          <h2 style={{ fontSize: 20 }}>Location for {title}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {title} uses this phone's location so the payment can start. Dispatch asks before checkout, not during the customer's tap.
          </p>
          {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
          <button className="btn primary block" type="button" onClick={() => void allowLocationAndContinue()}>Allow location</button>
        </>
      )}

      {phase === "terms" && (
        <>
          <h2 style={{ fontSize: 20 }}>Apple's terms</h2>
          <p className="muted" style={{ margin: 0 }}>
            Tap to Pay on iPhone terms are shown by Apple on this iPhone. An owner or manager accepts them for the business. Dispatch does not replace that screen.
          </p>
          {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
          <button className="btn primary block" type="button" onClick={() => void configure()}>Accept Apple's Tap to Pay on iPhone terms</button>
        </>
      )}

      {phase === "progress" && (
        <>
          <h2 style={{ fontSize: 20 }}>Configuring {title}</h2>
          <p className="muted" style={{ margin: 0 }}>{status}</p>
          <div className="ttp-progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} role="progressbar">
            <i style={{ width: `${pct}%` }} />
          </div>
          <p className="small muted" style={{ margin: 0 }}>{title} is not ready for use until configuration finishes.</p>
        </>
      )}

      {phase === "educate" && (
        <>
          <h2 style={{ fontSize: 20 }}>How a customer pays</h2>
          {howToTap === "shown" && ios && <p className="muted" style={{ margin: 0 }}>Apple's How to Tap guide is on screen. You can open it again from Settings.</p>}
          {(howToTap !== "shown" || !ios) && (
            <>
              <ol className="muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8 }}>
                <li>Open the invoice and choose Take payment, then Card.</li>
                <li>Choose {title}.</li>
                <li>{ios ? "Ask the customer to hold their contactless card at the top of this iPhone." : "Ask the customer to hold their contactless card on the back of this phone."}</li>
                <li>Apple Pay and other digital wallets work the same way. The customer holds their own phone near yours.</li>
                <li>If a PIN is requested, the customer enters it on this phone. The PIN screen includes accessibility options.</li>
                <li>If a card cannot be read, use the QR code so the customer can pay with a payment link.</li>
              </ol>
              {ios && howToTap === "fallback" && <p className="small muted" style={{ margin: 0 }}>This iPhone cannot show Apple's guide right now. Use the steps above.</p>}
            </>
          )}
          {ios && (
            <button className="btn block" type="button" onClick={() => void showEducation()}>
              {howToTap === "shown" ? "Show Apple's How to Tap guide again" : "Show Apple's How to Tap guide"}
            </button>
          )}
          <button className="btn primary block" type="button" onClick={() => setPhase("ready")}>Continue</button>
        </>
      )}

      {phase === "ready" && (
        <>
          <h2 style={{ fontSize: 20 }}>Try {title}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {canTakePayment
              ? `This phone is ready. Take the payment on the invoice you have open.`
              : `Open an invoice, choose Take payment, then ${title}. You can review these steps later in Settings.`}
          </p>
          {canTakePayment && (
            <button className="btn primary grow" type="button" onClick={() => { rememberReviewed(); onStart(); }}>{Icon.card} Take the payment</button>
          )}
          {!canTakePayment && <button className="btn primary block" type="button" onClick={onStart}>Done</button>}
        </>
      )}

      {phase === "error" && (
        <>
          <h2 style={{ fontSize: 20 }}>{title}</h2>
          {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
          <button className="btn primary block" type="button" onClick={() => setPhase("intro")}>Back</button>
        </>
      )}
    </div>
  );
}

export function tapToPayCanAccept(role: string | null | undefined): boolean {
  return canAcceptTapToPayTerms(role);
}
