import { useState } from "react";
import InvoiceForm from "../components/InvoiceForm";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useData } from "../lib/app";
import { invoiceTotals, lineTotal, money } from "../lib/money";
import { fmtDate } from "../lib/dates";
import { Icon, Spinner, useToast, useConfirm } from "../components/ui";
import { EstimateBadge } from "./Estimates";
import EstimateForm from "../components/EstimateForm";
import JobForm from "../components/JobForm";
import { portalPreviewUrl, portalUrl } from "../lib/publicLinks";
import { buildDocPdf, savePdf } from "../lib/pdf";
import { openPrintable, renderTemplate } from "../lib/customHtml";
import { quoteUrl } from "../lib/publicLinks";
import SendSheet from "../components/SendSheet";
import PrintHeader from "../components/PrintHeader";
import type { Estimate, EstimateStatus, TierId } from "../lib/types";
import { customerQuote, needsChoice, tierLabel, tierTotal, validTiers, withChoice } from "../lib/tiers";
import { MemberPriceNote, MemberSavingsLine } from "../components/MemberSavings";
import { activeMember, documentHasMemberPrice, memberSavingsAmount, memberSavingsCents } from "../lib/membership";
import { formatOffer, offerHours, type OfferSlot } from "../lib/offerSlots";
import { offeredPlanPriceLabel, readOfferedPlanIds } from "../lib/offeredPlans";

export default function EstimateDetail() {
  const { id } = useParams();
  const { loading, store, business, estimates, invoices, leads, customerById, refresh, memberships, membershipPlans } = useData();
  const nav = useNavigate();
  const toast = useToast();
  const ask = useConfirm();
  const [editing, setEditing] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [offer, setOffer] = useState<TierId | null>(null);
  const [invOpen, setInvOpen] = useState(false);

  if (loading) return <Spinner />;
  const est = estimates.find((e) => e.id === id);
  if (!est) return <div className="empty">Estimate not found. <Link to="/estimates" style={{ color: "var(--brand)" }}>Back to estimates</Link></div>;

  const customer = customerById(est.customer_id);
  const tiers = validTiers(est.tiers);
  const waiting = needsChoice(est); // office has three options and has not sent one yet
  const quotedItems = offer && tiers ? (tiers.find((t) => t.id === offer)?.items ?? est.items) : customerQuote(est).items;
  const totals = invoiceTotals({ items: quotedItems, tax_rate: est.tax_rate });
  const offeredPlans = readOfferedPlanIds(est.offered_plan_ids).flatMap((id) => {
    const plan = membershipPlans.find((p) => p.id === id);
    return plan ? [plan] : [];
  });

  async function setStatus(status: EstimateStatus, msg: string) {
    setBusy(true);
    try {
      await store.saveRow("estimates", { ...est!, status });
      // Keep the linked lead's pipeline stage in step with the quote.
      const lead = leads.find((l) => l.estimate_id === est!.id);
      const stage = status === "sent" ? "quote_sent" : status === "approved" ? "work_order" : status === "declined" ? "declined" : null;
      if (lead && stage) await store.saveRow("leads", { ...lead, stage });
      await refresh();
      toast(msg);
    } finally {
      setBusy(false);
    }
  }

  function withOffered(base: Estimate, slots?: OfferSlot[]): Estimate {
    if (!slots || (!slots.length && base.offered_slots == null)) return base;
    return { ...base, offered_slots: slots };
  }

  async function saveOffered(slots: OfferSlot[]) {
    const current = est!;
    const next = withOffered(current, slots);
    if (next === current || JSON.stringify(next.offered_slots ?? []) === JSON.stringify(current.offered_slots ?? [])) return;
    await store.saveRow("estimates", next);
    await refresh();
  }

  async function markSent(choice: TierId | null, slots?: OfferSlot[]) {
    setBusy(true);
    try {
      const base = choice ? withChoice(est!, choice) : est!;
      const next = { ...withOffered(base, slots), status: "sent" as EstimateStatus };
      await store.saveRow("estimates", next);
      const lead = leads.find((l) => l.estimate_id === est!.id);
      if (lead) await store.saveRow("leads", { ...lead, stage: "quote_sent" });
      await refresh();
      toast("Quote sent");
    } finally {
      setBusy(false);
    }
  }

  async function createInvoice() {
    setBusy(true);
    try {
      const inv = await store.saveInvoice({
        number: Math.max(1000, ...invoices.map((i) => i.number)) + 1,
        customer_id: est!.customer_id,
        job_id: est!.job_id,
        status: "draft",
        items: est!.items,
        tax_rate: est!.tax_rate,
        issued_at: new Date().toISOString(),
        due_at: new Date(Date.now() + 14 * 86400_000).toISOString(),
        qbo_id: null,
      });
      await store.saveRow("estimates", { ...est!, invoice_id: inv.id });
      await refresh();
      toast("Draft invoice created");
      nav(`/invoices/${inv.id}`);
    } finally {
      setBusy(false);
    }
  }

  const link = quoteUrl(est.public_token);
  const first = customer?.name.split(" ")[0] ?? "there";
  const subject = `Estimate #${est.number} from ${business.name}`;
  const saved = memberSavingsCents(quotedItems);
  const savingsLine = saved > 0 ? `\nMember savings: ${memberSavingsAmount(saved)}` : "";
  const body = `Hi ${first},\n\nYour estimate for ${est.title} is attached: ${money(totals.total)}, valid until ${fmtDate(est.valid_until)}.${savingsLine}${link ? `\n\nView and accept it online: ${link}` : "\n\nReply to approve and we will schedule your service."}\n\nThank you,\n${business.name}${business.phone ? `\n${business.phone}` : ""}`;
  const chosenImage = tiers?.find((t) => t.id === est.chosen_tier)?.image;
  const makePdf = () => buildDocPdf({ kind: "Estimate", number: est.number, business, customer, items: quotedItems, tax_rate: est.tax_rate, issued: est.issued_at, dateLabel: "Valid until", dateValue: est.valid_until, notes: est.notes, deposit_cents: est.deposit_cents, option_image: chosenImage });

  return (
    <div className="stack">
      <PrintHeader title={`Estimate #${est.number}`} />
      <div className="page-head">
        <div>
          <Link to="/estimates" className="small muted bold no-print">← Estimates</Link>
          <h1 className="page-title" style={{ fontSize: 24 }}>{est.title}</h1>
          <p className="page-sub">#{est.number} · {customer?.name} {(activeMember(est.customer_id, memberships) || documentHasMemberPrice(quotedItems)) && <span className="badge good">Member</span>} · valid until {fmtDate(est.valid_until)}</p>
        </div>
        <EstimateBadge status={est.status} />
      </div>

      <div className="card">
        <div className="card-title">Scope &amp; pricing{tiers && est.chosen_tier ? ` · ${tierLabel(tiers.find((t) => t.id === est.chosen_tier) ?? { id: est.chosen_tier })} sent` : ""}</div>
        {waiting && tiers && est.status === "draft" && (
          <div className="stack">
            <div className="notice">Review the three prices, then send one. The customer only sees the option you send.</div>
            {tiers.map((t) => (
              <div key={t.id} className="card" style={{ margin: 0 }}>
                <div className="row between"><b>{tierLabel(t)}</b><b className="num">{money(tierTotal(t, est.tax_rate))}</b></div>
                {t.summary && <div className="small muted">{t.summary}</div>}
                {t.image && <img src={t.image} alt="" style={{ maxWidth: "100%", maxHeight: 140, objectFit: "contain", borderRadius: 8, margin: "8px 0" }} />}
                {t.items.map((li, i) => (
                  <div key={i} className="row between small" style={{ padding: "4px 0" }}><span>{li.description || "Item"} <span className="muted">{li.qty} × {money(li.unit_cents)}</span>{li.member_label && <span style={{ color: "var(--good)" }}> · <MemberPriceNote li={li} /></span>}</span><span className="num">{money(lineTotal(li))}</span></div>
                ))}
                <MemberSavingsLine items={t.items} />
              </div>
            ))}
            <div className="small muted">Prices include {est.tax_rate}% tax. The other options are not on the quote, the PDF, or the text.</div>
          </div>
        )}
        {!(waiting && tiers && est.status === "draft") && quotedItems.map((li, i) => (
          <div key={i} className="row between" style={{ padding: "8px 0", borderTop: i ? "1px solid var(--line)" : 0 }}>
            <div className="grow">
              <div className="bold">{li.description || "Item"}</div>
              <div className="small muted">{li.qty} × {money(li.unit_cents)}</div>
              {li.member_label && <div className="small" style={{ color: "var(--good)" }}><MemberPriceNote li={li} /></div>}
            </div>
            <div className="bold num">{money(lineTotal(li))}</div>
          </div>
        ))}
        {!(waiting && tiers && est.status === "draft") && <div className="totals">
          <MemberSavingsLine items={quotedItems} />
          <div className="t muted"><span>Subtotal</span><span className="num">{money(totals.subtotal)}</span></div>
          <div className="t muted"><span>Tax ({est.tax_rate}%)</span><span className="num">{money(totals.tax)}</span></div>
          <div className="t grand"><span>Total</span><span className="num">{money(totals.total)}</span></div>
        </div>}
        {est.notes && <p className="small" style={{ marginTop: 12, whiteSpace: "pre-wrap" }}>{est.notes}</p>}
        {offeredPlans.length > 0 && (
          <p className="small" style={{ marginTop: 12 }}>
            <b>Plans offered:</b> {offeredPlans.map((p) => `${p.name}${offeredPlanPriceLabel(p, money) ? ` (${offeredPlanPriceLabel(p, money)})` : ""}`).join(" · ")}
          </p>
        )}
        {!!est.offered_slots?.length && <p className="small" style={{ marginTop: 12 }}><b>Times offered:</b> {est.offered_slots.map((s) => formatOffer(s.start, s.end, offerHours(business.hours).tz)).join(" · ")}</p>}
        {!!est.schedule_note && <p className="small" style={{ marginTop: 8 }}><b>Customer asked for other times:</b> {est.schedule_note}</p>}
      </div>

      <div className="card stack no-print">
        {est.status === "draft" && waiting && tiers && (
          <>
            <div className="notice">Pick the option to send. The customer gets that price only.</div>
            {tiers.map((t) => (
              <button key={t.id} className="btn primary block" disabled={busy} onClick={() => { setOffer(t.id); setSendOpen(true); }}>
                {Icon.send} Send {tierLabel(t)} · {money(tierTotal(t, est.tax_rate))}
              </button>
            ))}
          </>
        )}
        {est.status === "draft" && !waiting && (
          <>
            <div className="notice">Send the quote to the customer by email or text with the PDF attached, then mark it as sent.</div>
            <button className="btn primary block" onClick={() => setSendOpen(true)}>{Icon.send} Send quote</button>
          </>
        )}
        {est.status === "sent" && (
          <>
            <div className="card-title" style={{ margin: 0 }}>Customer's answer</div>
            {waiting && <div className="notice">This quote was saved with three options and none was locked. The customer sees the price above.</div>}
            <div className="row wrap answer-actions">
              <button className="btn good grow" disabled={busy} onClick={() => setStatus("approved", "Estimate approved")}>{Icon.check} Mark approved</button>
              <button className="btn danger grow" disabled={busy} onClick={() => setStatus("declined", "Marked declined")}>Declined</button>
              <button className="btn grow" onClick={() => setSendOpen(true)}>Resend</button>
            </div>
          </>
        )}
        {est.status === "declined" && <button className="btn" disabled={busy} onClick={() => setStatus("sent", "Reopened")}>Reopen as sent</button>}
        {est.status === "approved" && (
          <>
            <div className="card-title" style={{ margin: 0 }}>Next steps</div>
            <div className="row wrap">
              {est.job_id ? <Link className="btn grow" to={`/jobs/${est.job_id}`}>View job</Link> : <button className="btn primary grow" onClick={() => setScheduling(true)}>Schedule the job</button>}
              {est.invoice_id && invoices.some((i) => i.id === est.invoice_id) ? <Link className="btn grow" to={`/invoices/${est.invoice_id}`}>View invoice</Link> : <button className="btn grow" disabled={busy} onClick={() => setInvOpen(true)}>Create invoice</button>}
            </div>
          </>
        )}
      </div>

      <div className="row wrap no-print doc-actions">
        <button className="btn grow" onClick={async () => void savePdf(await makePdf(), `Estimate-${est.number}.pdf`)}>Download PDF</button>
        <button className="btn grow" onClick={async () => void savePdf(await makePdf(), `Estimate-${est.number}.pdf`, true)}>Share PDF</button>
        {est.status !== "draft" && <button className="btn grow" onClick={() => setSendOpen(true)}>Email / Text</button>}
        <button className="btn grow" onClick={() => setEditing(true)}>Edit</button>
        <button className="btn grow" onClick={async () => { await store.saveRow("doc_templates", { kind: "estimate", name: est.title, trade: "", title: est.title, notes: est.notes, items: est.items, hours: 2 }); await refresh(); toast("Saved as a template"); }}>Save as template</button>
        <button className="btn danger grow" onClick={async () => { if (await ask({ title: "Delete this estimate?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true })) { await store.deleteRow("estimates", est.id); await refresh(); nav("/estimates"); } }}>Delete</button>
      </div>

      {invOpen && est && <InvoiceForm estimateId={est.id} customerId={est.customer_id} jobId={est.job_id ?? undefined} onClose={() => setInvOpen(false)} onSaved={(i) => nav(`/invoices/${i.id}`)} />}
      {sendOpen && (
        <SendSheet kind="quote" title="Send quote" filename={`Estimate-${est.number}.pdf`} makePdf={makePdf} portalLink={link || portalPreviewUrl()} docTitle={est.title} amount={money(totals.total)} memberSavings={saved > 0 ? memberSavingsAmount(saved) : undefined} validUntil={fmtDate(est.valid_until)} to={customer?.email} phone={customer?.phone} subject={subject} body={body}
          hours={business.hours} durationMin={est.duration_min} initialSlots={est.offered_slots} onSaveSlots={saveOffered}
          onConfirm={est.status === "draft" ? (slots) => markSent(offer, slots) : undefined} onClose={() => { setSendOpen(false); setOffer(null); }} />
      )}
      {editing && <EstimateForm estimate={est} onClose={() => setEditing(false)} />}
      {scheduling && (
        <JobForm
          defaultCustomer={est.customer_id}
          defaultTitle={est.title}
          onClose={() => setScheduling(false)}
          onSaved={async (job) => {
            await store.saveRow("estimates", { ...est, job_id: job.id });
            const lead = leads.find((l) => l.estimate_id === est.id);
            if (lead) await store.saveRow("leads", { ...lead, job_id: job.id, stage: "work_order" });
            await refresh();
            nav(`/jobs/${job.id}`);
          }}
        />
      )}
    </div>
  );
}
