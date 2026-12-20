import { Capacitor } from "@capacitor/core";
import { errMsg } from "../lib/errors";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Icon, Sheet, useToast } from "./ui";
import { useData } from "../lib/app";
import type { Customer, Invoice, PayMethod } from "../lib/types";
import { money } from "../lib/money";
import { tapToPayBlocker, tapToPayDeviceBlocker, tapToPayMessage, tapToPayOffer } from "../lib/tapToPay";
import { cancelTapToPay, collectTapToPay, phoneHasNfc } from "../lib/terminalPay";
import { TapToPayOnboarding, tapToPayReviewed } from "./TapToPayOnboarding";
import { CustomerText } from "./CustomerText";

/** Card payment: hosted checkout link + QR the customer can scan with their own phone. */
export function CardPaySheet({ invoice, customer, balance, onClose }: { invoice: Invoice; customer?: Customer; balance: number; onClose(): void }) {
  const { store, refresh } = useData();
  const toast = useToast();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [link, setLink] = useState<{ url: string; demo: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    let live = true;
    store
      .createPayLink(invoice.id)
      .then((l) => live && setLink(l))
      .catch((e) => live && setErr(errMsg(e, "Could not create a payment link")));
    return () => {
      live = false;
    };
  }, [store, invoice.id]);

  useEffect(() => {
    if (link && canvas.current) void QRCode.toCanvas(canvas.current, link.url, { width: 220, margin: 1 });
  }, [link]);

  async function simulate() {
    setPaying(true);
    try {
      await new Promise((r) => setTimeout(r, 900));
      await store.recordPayment({ invoice_id: invoice.id, amount_cents: balance, method: "card" });
      await refresh();
      toast(`${money(balance)} paid by card`);
      onClose();
    } finally {
      setPaying(false);
    }
  }

  const smsBody = `Hi ${customer?.name.split(" ")[0] ?? "there"}, here's your secure payment link for invoice #${invoice.number} (${money(balance)}): ${link?.url ?? ""}`;

  return (
    <Sheet title={`Pay ${money(balance)} by card`} onClose={onClose}>
      <div className="stack">
        {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
        {!link && !err && <div className="spinner" />}
        {link && (
          <>
            <p className="muted small" style={{ textAlign: "center", margin: 0 }}>Have the customer scan to pay.</p>
            <p className="small muted" style={{ textAlign: "center", margin: 0 }}>Text the link instead.</p>
            <div className="qr"><canvas ref={canvas} width={220} height={220} /></div>

            {link.demo ? (
              <div className="stack">
                <div className="fake-card">
                  <div className="row between"><span className="demo-tag">Demo</span><span className="small">Simulated checkout</span></div>
                  <div style={{ fontSize: 18, letterSpacing: 2, margin: "16px 0 6px" }} className="num">4242 4242 4242 4242</div>
                  <div className="small" style={{ opacity: 0.75 }}>Test card · no real charge</div>
                </div>
                <button className="btn good block" onClick={simulate} disabled={paying} style={{ minHeight: 54 }}>
                  {paying ? "Processing..." : `Simulate customer paying ${money(balance)}`}
                </button>
              </div>
            ) : (
              <button className="btn block" onClick={async () => { await refresh(); toast("Refreshed"); }}>I've been paid, refresh</button>
            )}

            <div className="grid2">
              <CustomerText phone={customer?.phone ?? ""} body={smsBody}>{Icon.send} Text link</CustomerText>
              <button className="btn" onClick={async () => { await navigator.clipboard?.writeText(link.url); toast("Link copied"); }}>Copy link</button>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** Cash / check / other payments entered by hand. */
export function ManualPaySheet({ invoice, balance, onClose }: { invoice: Invoice; balance: number; onClose(): void }) {
  const { store, refresh, jobs, leads } = useData();
  const toast = useToast();
  const [method, setMethod] = useState<PayMethod>("cash");
  const [amount, setAmount] = useState((balance / 100).toFixed(2));
  const [busy, setBusy] = useState(false);

  async function save() {
    const cents = Math.round(parseFloat(amount) * 100);
    if (!cents || cents <= 0) return toast("Enter an amount");
    if (cents > balance) return toast(`That's more than the ${money(balance)} due`);
    setBusy(true);
    try {
      if (invoice.status === "draft") await store.saveInvoice({ ...invoice, status: "sent" });
      await store.recordPayment({ invoice_id: invoice.id, amount_cents: cents, method });
      if (cents === balance && invoice.job_id) {
        // Paid in full: the job is done and the work order leaves the list (the database does this too).
        // A required checklist or a required end-of-job answer keeps the job open.
        const job = jobs.find((j) => j.id === invoice.job_id);
        let finished = !job || job.status === "completed" || job.status === "canceled";
        if (job && job.status !== "completed" && job.status !== "canceled") {
          try { await store.saveJob({ ...job, status: "completed" }); finished = true; } catch { finished = false; }
        }
        if (finished) for (const l of leads.filter((x) => x.job_id === invoice.job_id && x.stage === "work_order")) await store.saveRow("leads", { ...l, stage: "completed" }).catch(() => undefined);
      }
      await refresh();
      toast(cents === balance ? "Invoice marked paid" : `${money(cents)} recorded`);
      onClose();
    } catch (e) {
      toast(errMsg(e, "Could not record payment"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Mark paid" onClose={onClose}>
      <div className="stack">
        <div className="chips">
          {(["cash", "check", "other"] as PayMethod[]).map((m) => (
            <button key={m} className={`chip${method === m ? " on" : ""}`} onClick={() => setMethod(m)}>{m === "other" ? "Other (Zelle, Venmo...)" : m[0].toUpperCase() + m.slice(1)}</button>
          ))}
        </div>
        <label className="field">
          <span>Amount received (balance due {money(balance)})</span>
          <input className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <div className="sheet-actions">
          <button className="btn good block" onClick={save} disabled={busy}>{busy ? "Saving..." : "Mark paid"}</button>
        </div>
      </div>
    </Sheet>
  );
}

function TapPaySheet({ invoiceId, merchantName, onClose, onPaid }: { invoiceId: string; merchantName: string; onClose(): void; onPaid(): void }) {
  const [status, setStatus] = useState("Getting Tap to Pay ready...");
  const [err, setErr] = useState<string | null>(null);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const close = () => { void cancelTapToPay(); onClose(); };
  useEffect(() => {
    let stop = false;
    collectTapToPay(invoiceId, (message) => { if (!stop) setStatus(message); }, merchantName)
      .then(() => { if (!stop) void paid.current(); })
      .catch((e) => { if (!stop) setErr(tapToPayMessage(e instanceof Error ? e.message : "Tap to Pay didn't go through.")); });
    return () => { stop = true; void cancelTapToPay(); };
  }, [invoiceId, merchantName]);
  return (
    <Sheet title={Capacitor.getPlatform() === "ios" ? "Tap to Pay on iPhone" : "Tap to Pay"} onClose={close}>
      <div className="stack">
        {!err && <p style={{ margin: 0 }}>{status}</p>}
        {!err && <button className="btn block" onClick={close}>Cancel</button>}
        {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
        {err && <button className="btn block" onClick={close}>Use the QR code</button>}
      </div>
    </Sheet>
  );
}

/** First step of taking payment on the spot: cash/check or card. */
export function TakePaymentSheet({ invoice, customer, balance, onClose }: { invoice: Invoice; customer?: Customer; balance: number; onClose(): void }) {
  const { store, refresh, business } = useData();
  const toast = useToast();
  const offer = tapToPayOffer();
  const [step, setStep] = useState<"pick" | "cash" | "card-how" | "card" | "tap" | "setup">("pick");
  const [busy, setBusy] = useState(false);

  async function ensureSent(next: "cash" | "card-how") {
    setBusy(true);
    try {
      if (invoice.status === "draft") { await store.saveInvoice({ ...invoice, status: "sent" }); await refresh(); }
      setStep(next);
    } catch (e) {
      toast(errMsg(e, "Could not start payment"));
    } finally {
      setBusy(false);
    }
  }

  async function chooseCard() {
    setBusy(true);
    try {
      if (invoice.status === "draft") { await store.saveInvoice({ ...invoice, status: "sent" }); await refresh(); }
      setStep(offer === "hidden" ? "card" : "card-how");
    } catch (e) {
      toast(errMsg(e, "Could not start payment"));
    } finally {
      setBusy(false);
    }
  }

  async function openTap() {
    if (offer !== "ready") return;
    const block = tapToPayBlocker({ stripeConnected: business.stripe_connected, address: business.address });
    if (block) { toast(block); return; }
    if (!tapToPayReviewed()) { setStep("setup"); return; }
    const device = tapToPayDeviceBlocker({
      platform: Capacitor.getPlatform(),
      userAgent: navigator.userAgent,
      hasNfc: await phoneHasNfc(),
    });
    if (device) { toast(device); return; }
    setStep("tap");
  }

  if (step === "setup") return (
    <Sheet title={Capacitor.getPlatform() === "ios" ? "Tap to Pay on iPhone" : "Tap to Pay"} onClose={() => setStep("card-how")}>
      <TapToPayOnboarding
        stripeConnected={Boolean(business.stripe_connected)}
        address={business.address}
        canTakePayment={offer === "ready"}
        onStart={() => setStep("tap")}
      />
    </Sheet>
  );
  if (step === "cash") return <ManualPaySheet invoice={{ ...invoice, status: "sent" }} balance={balance} onClose={onClose} />;
  if (step === "card") return <CardPaySheet invoice={{ ...invoice, status: "sent" }} customer={customer} balance={balance} onClose={onClose} />;
  if (step === "tap") return <TapPaySheet invoiceId={invoice.id} merchantName={business.name || "Business"} onClose={() => setStep("card-how")} onPaid={async () => { await refresh(); toast("Payment received"); onClose(); }} />;
  if (step === "card-how") return (
    <Sheet title={`Card · ${money(balance)}`} onClose={onClose}>
      <div className="stack">
        <button className="btn primary block" style={{ minHeight: 64 }} onClick={() => setStep("card")}>{Icon.card} QR code</button>
        <p className="small muted" style={{ margin: 0 }}>Have the customer scan to pay.</p>
        {offer === "ready" && <button className="btn block" style={{ minHeight: 64 }} onClick={() => void openTap()}>{Capacitor.getPlatform() === "ios" ? "Tap to Pay on iPhone" : "Tap to Pay"}</button>}
      </div>
    </Sheet>
  );
  return (
    <Sheet title={`Take payment · ${money(balance)}`} onClose={onClose}>
      <div className="stack">
        <button className="btn good block" style={{ minHeight: 64 }} disabled={busy} onClick={() => void ensureSent("cash")}>{Icon.check} Cash, check or other</button>
        <button className="btn primary block" style={{ minHeight: 64 }} disabled={busy} onClick={() => void chooseCard()}>{Icon.card} Card</button>
        <p className="small muted" style={{ margin: 0 }}>{offer === "hidden" ? "Card: the customer scans a QR code on their own phone." : "Card: the customer scans a QR code, or taps their card on this phone."}</p>
      </div>
    </Sheet>
  );
}
