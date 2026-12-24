import { FlagBanner, useBlockedGuard } from "./FlagBanner";
import { errMsg } from "../lib/errors";
import { useState } from "react";
import { MemberSavingsLine } from "./MemberSavings";
import { useMemberPricing, useReprice } from "../lib/useMemberPricing";
import { Field, Sheet, useToast } from "./ui";
import { useData } from "../lib/app";
import type { Estimate, Invoice, LineItem } from "../lib/types";
import { addDays, fromDateInput, toDateInput } from "../lib/dates";
import { invoiceTotals, money } from "../lib/money";
import TemplatePicker from "./TemplatePicker";
import { defaultTaxRate } from "../lib/stateTax";
import PriceGuide from "./PriceGuide";
import { LineItemsEditor, type Row, rowsToItems, toRow } from "./LineItems";
import { invoiceEstimates } from "../lib/invoiceSource";
import { useChecklistBlock } from "./ChecklistGate";

export default function InvoiceForm({ invoice, jobId, customerId, estimateId, onClose, onSaved }: {
  invoice?: Invoice;
  jobId?: string;
  customerId?: string;
  estimateId?: string; // start from this estimate
  onClose(): void;
  onSaved?(i: Invoice): void;
}) {
  const { store, customers, jobs, invoices, estimates, business, refresh } = useData();
  const block = useChecklistBlock(invoice?.job_id ?? jobId);
  const toast = useToast();
  const job = jobs.find((j) => j.id === (invoice?.job_id ?? jobId));

  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [cust, setCust] = useState(invoice?.customer_id ?? customerId ?? estimates.find((e) => e.id === estimateId)?.customer_id ?? job?.customer_id ?? customers[0]?.id ?? "");
  const { member, apply, ruleKey } = useMemberPricing(cust);
  // A job copies only its own estimate. Otherwise only this customer's estimate. Never someone else's, even a higher number.
  const estsFor = (cid: string) => invoice ? [] : invoiceEstimates(estimates, { customerId: cid, jobId: job?.id, estimateId });
  const estFor = (cid: string) => estsFor(cid)[0];
  const picked = estimateId ? estimates.find((e) => e.id === estimateId) : undefined;
  const est0 = picked ?? estFor(invoice?.customer_id ?? customerId ?? job?.customer_id ?? customers[0]?.id ?? "");
  const fill = (e: typeof est0) => e ? e.items.map((li) => {
    const r = toRow(li);
    // A bare description like "Replacement" gets the estimate title so the invoice says what it was for.
    if (e.title && r.description.trim().split(/\s+/).length <= 2 && !r.description.toLowerCase().includes(e.title.toLowerCase())) r.description = `${r.description.trim()} - ${e.title}`.replace(/^ - /, "");
    return r;
  }) : [];
  const [fromEst, setFromEst] = useState<Estimate | undefined>(est0);
  const [touched, setTouched] = useState(false);
  const [rows, setRows] = useState<Row[]>(
    invoice ? invoice.items.map(toRow) : est0 ? fill(est0) : [{ description: job?.title ?? "", qty: "1", price: "" }],
  );
  useReprice(cust, ruleKey, member, apply, setRows);
  const [taxRate, setTaxRate] = useState(String(invoice?.tax_rate ?? est0?.tax_rate ?? defaultTaxRate(business)));
  const [due, setDue] = useState(toDateInput(invoice?.due_at ?? addDays(new Date(), 14).toISOString()));
  const [issued, setIssued] = useState(toDateInput(invoice?.issued_at ?? new Date().toISOString()));
  const [notes, setNotes] = useState(invoice?.notes ?? (est0 ? `For estimate #${est0.number}: ${est0.title}` : ""));
  const [deposit, setDeposit] = useState(invoice?.deposit_cents ? String((invoice.deposit_cents / 100).toFixed(2)) : (est0?.deposit_cents ? String((est0.deposit_cents / 100).toFixed(2)) : ""));
  const [busy, setBusy] = useState(false);
  const suggested = Math.max(business.invoice_next ?? 0, Math.max(1000, ...invoices.map((i) => i.number)) + 1);
  const [numStr, setNumStr] = useState(String(invoice?.number ?? suggested));
  const numTouched = numStr !== String(suggested);

  const items: LineItem[] = rowsToItems(rows);
  const totals = invoiceTotals({ items, tax_rate: parseFloat(taxRate) || 0 });

  const guard = useBlockedGuard();
  async function save() {
    if (!cust) return toast("Pick a customer");
    if (!invoice && !(await guard(customers.find((x) => x.id === cust)))) return;
    if (cust === "__new__" && !`${newFirst} ${newLast}`.trim()) return toast("Add the customer's first or last name");
    if (items.length === 0) return toast("Add at least one line item");
    if (!invoice && block) return toast(block);
    setBusy(true);
    try {
      let cid = cust;
      if (cid === "__new__") cid = (await store.saveCustomer({ first_name: newFirst.trim(), last_name: newLast.trim(), name: `${newFirst} ${newLast}`.trim(), phone: newPhone.trim(), email: "", address: job?.address ?? "", notes: "" })).id;
      const nextNumber = Math.max(business.invoice_next ?? 0, Math.max(1000, ...invoices.map((i) => i.number)) + 1);
      const wanted = Math.floor(Number(numStr));
      if (!Number.isFinite(wanted) || wanted < 1) { setBusy(false); return toast("Enter a valid invoice number"); }
      if (invoices.some((i) => i.number === wanted && i.id !== invoice?.id)) { setBusy(false); return toast(`Invoice #${wanted} already exists`); }
      const build = (n: number) => ({
        id: invoice?.id,
        number: numTouched || invoice ? wanted : n,
        customer_id: cid,
        job_id: invoice?.job_id ?? job?.id ?? fromEst?.job_id ?? null,
        status: invoice?.status ?? "draft",
        items,
        tax_rate: parseFloat(taxRate) || 0,
        issued_at: fromDateInput(issued),
        notes,
        due_at: fromDateInput(due),
        qbo_id: invoice?.qbo_id ?? null,
        deposit_cents: Math.max(0, Math.round((parseFloat(deposit) || 0) * 100)),
      });
      let saved;
      try {
        saved = await store.saveInvoice(build(nextNumber));
      } catch (err) {
        // Another device may have taken this number meanwhile: look again and use the next free one.
        if (invoice || (err as { code?: string })?.code !== "23505") throw err;
        const fresh = await store.listInvoices();
        saved = await store.saveInvoice(build(Math.max(1000, ...fresh.map((i) => i.number)) + 1));
      }
      if (fromEst && !invoice && fromEst.customer_id === cid) await store.saveRow("estimates", { ...fromEst, invoice_id: saved.id });
      await refresh();
      toast(invoice ? "Invoice updated" : "Invoice created");
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast(errMsg(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={invoice ? `Edit invoice #${invoice.number}` : "New invoice"} onClose={onClose}>
      <div className="stack">
        <FlagBanner c={customers.find((x) => x.id === cust)} />
        {!invoice && block && <div className="notice warn">{block}</div>}
        <Field label="Customer">
          <select className="select" value={cust} onChange={(e) => {
            setCust(e.target.value);
            if (!invoice) {
              const e2 = estFor(e.target.value);
              setFromEst(e2);
              if (e2) { setRows(apply(fill(e2))); setTaxRate(String(e2.tax_rate)); setNotes(`For estimate #${e2.number}: ${e2.title}`); }
              else { setRows([{ description: job?.title ?? "", qty: "1", price: "" }]); setTaxRate(String(defaultTaxRate(business))); setNotes(""); }
            }
          }}>
            <option value="__new__">+ New customer</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        {cust === "__new__" && (
          <div className="grid2 stack-sm">
            <Field label="First name"><input className="input" value={newFirst} onChange={(e) => setNewFirst(e.target.value)} placeholder="Jane" /></Field>
            <Field label="Last name"><input className="input" value={newLast} onChange={(e) => setNewLast(e.target.value)} placeholder="Smith" /></Field>
            <Field label="Phone"><input className="input" type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="(916) 555-0100" /></Field>
          </div>
        )}

        {estsFor(cust).length > 0 && (
          <Field label="Start from estimate">
            <select className="select" value={fromEst?.id ?? ""} onChange={(e) => {
              const x = estimates.find((q) => q.id === e.target.value); setFromEst(x); setTouched(true);
              if (x) { setRows(apply(fill(x))); setTaxRate(String(x.tax_rate)); setNotes(`For estimate #${x.number}: ${x.title}`); }
              else { setRows([{ description: job?.title ?? "", qty: "1", price: "" }]); setTaxRate(String(defaultTaxRate(business))); setNotes(""); }
            }}>
              <option value="">None (blank invoice)</option>
              {estsFor(cust).map((x) => <option key={x.id} value={x.id}>#{x.number} · {x.title} · {money(invoiceTotals({ items: x.items, tax_rate: x.tax_rate }).total)}</option>)}
            </select>
          </Field>
        )}
        {member && <div className="notice">Member pricing is on for this customer. Price book items use the membership price.</div>}
        {!invoice && <TemplatePicker kind="estimate" onPick={(t) => { setTouched(true); setFromEst(undefined); setRows(apply(t.items.map(toRow))); }} />}
        <LineItemsEditor rows={rows} setRows={(r) => { setTouched(true); setRows(r); }} adjust={apply} />
        {!fromEst && !invoice && <PriceGuide title={job?.title ?? ""} items={rowsToItems(rows)} />}

        <div className="grid2 stack-sm">
          <Field label="Tax rate %"><input className="input" inputMode="decimal" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} /></Field>
          <Field label="Invoice number"><input className="input" inputMode="numeric" value={numStr} onChange={(e) => setNumStr(e.target.value.replace(/\D/g, ""))} /></Field>
          <Field label="Invoice date"><input className="input" type="date" value={issued} onChange={(e) => setIssued(e.target.value)} /></Field>
        </div>
        <Field label="Payment due">
          <input className="input" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          <div className="chips" style={{ marginTop: 8 }}>
            {([["On receipt", 0], ["Net 7", 7], ["Net 14", 14], ["Net 30", 30]] as [string, number][]).map(([l, n]) => (
              <button key={l} type="button" className="chip" onClick={() => setDue(toDateInput(addDays(new Date(fromDateInput(issued)), n).toISOString()))}>{l}</button>
            ))}
          </div>
        </Field>
        <Field label="Deposit ($)"><input className="input" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="0.00" /></Field>
        <Field label="Notes and payment terms (printed on the invoice)">
          <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Payment methods accepted, warranty, late fee policy" />
        </Field>

        <div className="totals" style={{ marginTop: 0 }}>
          <MemberSavingsLine items={items} />
          <div className="t muted"><span>Subtotal</span><span className="num">{money(totals.subtotal)}</span></div>
          <div className="t muted"><span>Tax</span><span className="num">{money(totals.tax)}</span></div>
          <div className="t grand"><span>Total</span><span className="num">{money(totals.total)}</span></div>
        </div>

        <button className="btn primary block" onClick={save} disabled={busy}>{busy ? "Saving..." : invoice ? "Save invoice" : "Create invoice"}</button>
      </div>
    </Sheet>
  );
}
