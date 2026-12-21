import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useData } from "../lib/app";
import { isManager } from "../lib/access";
import {
  consumeTapToPayIntroduce,
  rememberTapToPayAwareness,
  tapToPayAwarenessSeen,
  tapToPayOffer,
  tapToPayProductName,
} from "../lib/tapToPay";
import { warmTapToPay } from "../lib/terminalPay";
import { Sheet } from "./ui";
import { TapToPayOnboarding } from "./TapToPayOnboarding";

/** Full-screen awareness after login, plus reader warmup when the app is in the foreground. */
export default function TapToPayAwareness() {
  const { business, me, loading, roleReady } = useData();
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState(false);
  const offer = tapToPayOffer();
  const title = tapToPayProductName();

  useEffect(() => {
    if (offer !== "ready" || loading || !roleReady) return;
    const warm = () => { if (document.visibilityState === "visible" && business.stripe_connected) void warmTapToPay(); };
    warm();
    document.addEventListener("visibilitychange", warm);
    window.addEventListener("focus", warm);
    return () => {
      document.removeEventListener("visibilitychange", warm);
      window.removeEventListener("focus", warm);
    };
  }, [offer, loading, roleReady, business.stripe_connected]);

  useEffect(() => {
    if (offer !== "ready" || loading || !roleReady) return;
    const introduced = consumeTapToPayIntroduce();
    if (!business.stripe_connected && !introduced) return;
    if (introduced || !tapToPayAwarenessSeen()) setOpen(true);
  }, [offer, loading, roleReady, business.stripe_connected]);

  if (offer !== "ready") return null;

  function dismiss() {
    rememberTapToPayAwareness();
    setOpen(false);
    setSetup(false);
  }

  return (
    <>
      {open && !setup && (
        <div className="ttp-splash" role="dialog" aria-modal="true" aria-labelledby="ttp-splash-title">
          <div className="ttp-splash-body">
            <div className="small" style={{ letterSpacing: ".08em", textTransform: "uppercase", opacity: 0.7 }}>{Capacitor.getPlatform() === "ios" ? "Now available" : "On this phone"}</div>
            <h1 id="ttp-splash-title">{title}</h1>
            <p>
              {Capacitor.getPlatform() === "ios"
                ? "Accept contactless cards, Apple Pay, and other digital wallets on this iPhone. Enable it now so checkout is ready when a customer is standing with you."
                : "Accept contactless cards and digital wallets on this phone. Enable it now so checkout is ready when a customer is standing with you."}
            </p>
          </div>
          <div className="stack">
            <button className="btn primary block" type="button" onClick={() => { rememberTapToPayAwareness(); setSetup(true); }}>
              Enable {title}
            </button>
            <button className="btn block" type="button" onClick={dismiss}>Not now</button>
          </div>
        </div>
      )}
      {setup && (
        <Sheet title={title} onClose={dismiss}>
          <TapToPayOnboarding
            stripeConnected={Boolean(business.stripe_connected)}
            address={business.address}
            canTakePayment={false}
            canAcceptTerms={isManager(me.role)}
            onStart={dismiss}
          />
        </Sheet>
      )}
    </>
  );
}
