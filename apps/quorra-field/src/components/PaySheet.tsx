import { Capacitor } from "@capacitor/core";
import { errMsg } from "../lib/errors";
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Icon, Sheet, useToast } from "./ui";
import { useData } from "../lib/app";
import type { Customer, Invoice, PayMethod } from "../lib/types";
import { money } from "../lib/money";
import { fromDateInput, toInputDate } from "../lib/dates";
import { TAP_TO_PAY_ADMIN_MESSAGE, canAcceptTapToPayTerms, tapToPayBlocker, tapToPayDeviceBlocker, tapToPayMessage, tapToPayOffer, tapToPayProductName } from "../lib/tapToPay";
import { cancelTapToPay, collectTapToPay, phoneHasNfc, tapToPayTermsLinked } from "../lib/terminalPay";
import { TapToPayOnboarding } from "./TapToPayOnboarding";
import { CustomerText } from "./CustomerText";
import { buildDocPdf } from "../lib/pdf";
import SendSheet from "./SendSheet";
import { portalPreviewUrl, portalUrl } from "../lib/publicLinks";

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
  const [paidOn, setPaidOn] = useState(toInputDate(new Date()));
  const [busy, setBusy] = useState(false);

  async function save() {
    const cents = Math.round(parseFloat(amount) * 100);
    if (!cents || cents <= 0) return toast("Enter an amount");
    if (cents > balance) return toast(`That's more than the ${money(balance)} due`);
    if (!paidOn) return toast("Pick the payment date");
    setBusy(true);
    try {
      if (invoice.status === "draft") await store.saveInvoice({ ...invoice, status: "sent" });
      await store.recordPayment({ invoice_id: invoice.id, amount_cents: cents, method, paid_at: fromDateInput(paidOn) });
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
        <label className="field">
          <span>Payment date</span>
          <input className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </label>
        <div className="sheet-actions">
          <button className="btn good block" onClick={save} disabled={busy}>{busy ? "Saving..." : "Mark paid"}</button>
        </div>
      </div>
    </Sheet>
  );
}

function TapPaySheet({ invoice, customer, balance, merchantName, onClose, onPaid }: { invoice: Invoice; customer?: Customer; balance: number; merchantName: string; onClose(): void; onPaid(): void }) {
  const { business } = useData();
  const title = tapToPayProductName();
  const [status, setStatus] = useState(`Initializing ${title}. It will be ready soon.`);
  const [progress, setProgress] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const close = () => { void cancelTapToPay(); onClose(); };
  useEffect(() => {
    let stop = false;
    collectTapToPay(invoice.id, (message, value) => {
      if (stop) return;
      setStatus(message);
      if (typeof value === "number") setProgress(value);
    }, merchantName)
      .then(() => { if (!stop) { setDone(true); void paid.current(); } })
      .catch((e) => { if (!stop) setErr(tapToPayMessage(e instanceof Error ? e.message : "Tap to Pay didn't go through.")); });
    return () => { stop = true; void cancelTapToPay(); };
  }, [invoice.id, merchantName]);
  const pct = progress == null ? 8 : Math.max(8, Math.min(100, Math.round(progress * (progress <= 1 ? 100 : 1))));
  const makePdf = () => buildDocPdf({ kind: "Invoice", number: invoice.number, business, customer, items: invoice.items, tax_rate: invoice.tax_rate, issued: invoice.issued_at, dateLabel: "Due", dateValue: invoice.due_at, paid: balance, notes: invoice.notes });
  if (sendOpen) {
    const first = customer?.name.split(" ")[0] ?? "there";
    return (
      <SendSheet
        kind="invoice"
        docTitle={`Invoice #${invoice.number}`}
        amount={money(balance)}
        title="Send receipt"
        filename={`Receipt-${invoice.number}.pdf`}
        makePdf={makePdf}
        portalLink={portalUrl(customer?.portal_token) || portalPreviewUrl()}
        to={customer?.email}
        phone={customer?.phone}
        subject={`Receipt for invoice #${invoice.number} from ${business.name}`}
        body={`Hi ${first},\n\nThank you. We received your payment of ${money(balance)} for invoice #${invoice.number}.\n\n${business.name}`}
        onClose={() => setSendOpen(false)}
      />
    );
  }
  return (
    <Sheet title={title} onClose={done ? onClose : close}>
      <div className="stack">
        <div className="row between"><span className="muted">Amount</span><span className="bold num">{money(balance)}</span></div>
        {!err && !done && <p style={{ margin: 0 }}>{status}</p>}
        {!err && !done && (
          <div className="ttp-progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} role="progressbar">
            <i style={{ width: `${pct}%` }} />
          </div>
        )}
        {!err && !done && <button className="btn block" onClick={close}>Cancel</button>}
        {done && <div className="badge good" style={{ alignSelf: "flex-start" }}>Payment approved</div>}
        {done && <p className="muted" style={{ margin: 0 }}>The customer can get a receipt by text, email, or the invoice PDF.</p>}
        {done && <button className="btn primary block" onClick={() => setSendOpen(true)}>Send receipt</button>}
        {done && <button className="btn block" onClick={onClose}>Done</button>}
        {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
        {err && <p className="small muted" style={{ margin: 0 }}>The payment was declined, canceled, or timed out. Use the QR code if this phone cannot read the card.</p>}
        {err && <button className="btn block" onClick={close}>Use the QR code</button>}
      </div>
    </Sheet>
  );
}

/** First step of taking payment on the spot: cash/check or card. */
export function TakePaymentSheet({ invoice, customer, balance, onClose }: { invoice: Invoice; customer?: Customer; balance: number; onClose(): void }) {
  const { store, refresh, business, me } = useData();
  const toast = useToast();
  const offer = tapToPayOffer();
  const title = tapToPayProductName();
  const [step, setStep] = useState<"pick" | "cash" | "card-how" | "card" | "tap" | "setup" | "admin">("pick");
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

  async function chooseTap() {
    setBusy(true);
    try {
      if (invoice.status === "draft") { await store.saveInvoice({ ...invoice, status: "sent" }); await refresh(); }
      await openTap();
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
    const device = tapToPayDeviceBlocker({
      platform: Capacitor.getPlatform(),
      userAgent: navigator.userAgent,
      hasNfc: await phoneHasNfc(),
    });
    if (device) { toast(device); return; }
    if (Capacitor.getPlatform() === "ios") {
      const linked = await tapToPayTermsLinked();
      if (linked !== true) {
        setStep(canAcceptTapToPayTerms(me.role) ? "setup" : "admin");
        return;
      }
    }
    setStep("tap");
  }

  if (step === "setup") return (
    <Sheet title={title} onClose={() => setStep("card-how")}>
      <TapToPayOnboarding
        stripeConnected={Boolean(business.stripe_connected)}
        address={business.address}
        canTakePayment={offer === "ready"}
        canAcceptTerms={canAcceptTapToPayTerms(me.role)}
        onStart={() => setStep("tap")}
      />
    </Sheet>
  );
  if (step === "admin") return (
    <Sheet title={title} onClose={() => setStep("card-how")}>
      <div className="stack">
        <div className="notice">{TAP_TO_PAY_ADMIN_MESSAGE}</div>
        <button className="btn block" onClick={() => setStep("card")}>Use the QR code</button>
      </div>
    </Sheet>
  );
  if (step === "cash") return <ManualPaySheet invoice={{ ...invoice, status: "sent" }} balance={balance} onClose={onClose} />;
  if (step === "card") return <CardPaySheet invoice={{ ...invoice, status: "sent" }} customer={customer} balance={balance} onClose={onClose} />;
  if (step === "tap") return <TapPaySheet invoice={{ ...invoice, status: "sent" }} customer={customer} balance={balance} merchantName={business.name || "Business"} onClose={() => setStep("card-how")} onPaid={async () => { await refresh(); toast("Payment approved"); }} />;
  if (step === "card-how") return (
    <Sheet title={`Card · ${money(balance)}`} onClose={onClose}>
      <div className="stack">
        {offer === "ready" && <button className="btn primary block" style={{ minHeight: 64 }} onClick={() => void openTap()}>{title}</button>}
        {offer === "ready" && <p className="small muted" style={{ margin: 0 }}>The customer taps a contactless card or digital wallet on this phone.</p>}
        <button className={`btn block${offer === "ready" ? "" : " primary"}`} style={{ minHeight: 64 }} onClick={() => setStep("card")}>{Icon.card} QR code</button>
        <p className="small muted" style={{ margin: 0 }}>Have the customer scan to pay.</p>
      </div>
    </Sheet>
  );
  return (
    <Sheet title={`Take payment · ${money(balance)}`} onClose={onClose}>
      <div className="stack">
        {offer === "ready" && <button className="btn primary block" style={{ minHeight: 64 }} disabled={busy} onClick={() => void chooseTap()}>{title}</button>}
        <button className={`btn block${offer === "ready" ? "" : " primary"}`} style={{ minHeight: 64 }} disabled={busy} onClick={() => void chooseCard()}>{Icon.card} Card</button>
        <button className="btn good block" style={{ minHeight: 64 }} disabled={busy} onClick={() => void ensureSent("cash")}>{Icon.check} Cash, check or other</button>
        <p className="small muted" style={{ margin: 0 }}>{offer === "hidden" ? "Card: the customer scans a QR code on their own phone." : `${title} is first. The customer can also scan a QR code, or pay cash or check.`}</p>
      </div>
    </Sheet>
  );
}
