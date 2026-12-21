import { useData } from "../lib/app";
import { isManager } from "../lib/access";
import { tapToPayOffer, tapToPayProductName } from "../lib/tapToPay";
import { TapToPayOnboarding } from "../components/TapToPayOnboarding";
import { Link } from "react-router-dom";

/** Settings and Help entry for enabling Tap to Pay and reopening merchant education. */
export default function TapToPaySettings() {
  const { business, me } = useData();
  const title = tapToPayProductName();
  if (tapToPayOffer() !== "ready") {
    return (
      <div className="stack">
        <h1 className="page-title">{title}</h1>
        <p className="muted">Tap to Pay is available in the iPhone and Android apps.</p>
        <Link to="/settings" className="btn">Back to Settings</Link>
      </div>
    );
  }
  return (
    <div className="stack">
      <h1 className="page-title">{title}</h1>
      <p className="page-sub">Enable {title}, accept Apple's terms on iPhone, and review how a customer pays.</p>
      <div className="card">
        <TapToPayOnboarding
          stripeConnected={Boolean(business.stripe_connected)}
          address={business.address}
          canTakePayment={false}
          canAcceptTerms={isManager(me.role)}
          onStart={() => undefined}
        />
      </div>
    </div>
  );
}
