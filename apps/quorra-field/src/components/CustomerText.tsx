import { useState, type ReactNode } from "react";
import { useData } from "../lib/app";
import { quoTextingOn } from "../lib/integrationCard";
import { invokeEdge } from "../lib/edge";
import { Sheet, useToast } from "./ui";

/** Opens the phone's Messages app with the text filled in. */
export function smsHref(phone: string, body: string): string {
  return `sms:${phone}?&body=${encodeURIComponent(body)}`;
}

/** From Quo, after the person chose it. The server sends from their Quo number. */
export async function sendFromQuo(phone: string, body: string): Promise<{ sent: boolean; reason?: string; optedOut?: boolean }> {
  return invokeEdge("send-customer-text", { phone, body });
}

/** The two ways to send a text the person just asked for. Shown only when Quo is connected. */
export function TextRouteSheet({ phone, body, title = "Send text", onClose, onPhone, onQuo }: {
  phone: string; body: string; title?: string; onClose(): void; onPhone?(): void; onQuo?(): void;
}) {
  const { business, allows } = useData();
  const quoOn = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const number = business.quo_phone_number || "your Quo number";

  async function fromQuo() {
    setProblem(null);
    setBusy(true);
    try {
      const r = await sendFromQuo(phone, body);
      if (!r.sent) { setProblem(r.reason ?? "Text did not send"); return; }
      onQuo?.();
      onClose();
    } catch (e) { setProblem(e instanceof Error ? e.message : "Could not send"); } finally { setBusy(false); }
  }

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>{quoOn ? `From my phone uses this phone's number. From Quo uses ${number}.` : "From my phone uses this phone's number."}</p>
        {problem && <div className="error-banner" style={{ margin: 0 }}>{problem}</div>}
        <a className="btn" href={smsHref(phone, body)} onClick={() => { onPhone?.(); onClose(); }}>From my phone</a>
        {quoOn && <button className="btn primary" disabled={busy} onClick={() => void fromQuo()}>{busy ? "Sending..." : "From Quo"}</button>}
      </div>
    </Sheet>
  );
}

/**
 * A customer text button. With Quo connected, the tap asks From my phone or From Quo.
 * Without Quo, it opens Messages the way it always has.
 */
export function CustomerText({ phone, body, className = "btn", children, onPhone }: {
  phone: string; body: string; className?: string; children: ReactNode; onPhone?(): void;
}) {
  const { business, allows } = useData();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const quo = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  if (!quo) return <a className={className} href={smsHref(phone, body)} onClick={onPhone}>{children}</a>;
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{children}</button>
      {open && <TextRouteSheet phone={phone} body={body} onClose={() => setOpen(false)} onPhone={onPhone} onQuo={() => { onPhone?.(); toast("Text sent from your Quo number"); }} />}
    </>
  );
}
