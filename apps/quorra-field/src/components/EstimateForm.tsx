import { FlagBanner, useBlockedGuard } from "./FlagBanner";
import { errMsg } from "../lib/errors";
import { useEffect, useState } from "react";
import { resizeHousePhoto } from "../lib/housePhoto";
import { Link } from "react-router-dom";
import { Field, Sheet, useConfirm, useToast } from "./ui";
import { useData } from "../lib/app";
import type { Estimate, Tier, TierId } from "../lib/types";
import { TIER_IDS, TIER_LABEL, TIER_SUMMARY, tierLabel, validTiers } from "../lib/tiers";
import { suggestJobTiers } from "../lib/tierSuggest";
import { resolveRegion } from "../lib/region";
import { addDays, fromDateInput, toDateInput } from "../lib/dates";
import { invoiceTotals, money } from "../lib/money";
import TemplatePicker from "./TemplatePicker";
import PriceGuide from "./PriceGuide";
import { defaultTaxRate } from "../lib/stateTax";
import DurationField from "./DurationField";
import { LineItemsEditor, type Row, rowsToItems, toRow } from "./LineItems";
import { nextEstimateNumber } from "../lib/estimateNumber";
import { MemberSavingsLine } from "./MemberSavings";
import { useMemberPricing, useReprice } from "../lib/useMemberPricing";
import { offeredPlanPriceLabel, readOfferedPlanIds } from "../lib/offeredPlans";

export default function EstimateForm({ estimate, customerId, title: defaultTitle, jobId, leadAddress, onClose, onSaved }: {
  estimate?: Estimate;
  customerId?: string;
  title?: string;
  jobId?: string | null;
  /** Service address from the job or lead, used when the customer record has none. */
  leadAddress?: string;
  onClose(): void;
  onSaved?(e: Estimate): void;
}) {
  const { store, customers, estimates, business, priceItems, jobs, tierTemplates, can, allows, membershipPlans, refresh } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [cust, setCust] = useState(estimate?.customer_id ?? customerId ?? customers[0]?.id ?? "");
  const { member, apply, ruleKey } = useMemberPricing(cust);
  const [title, setTitle] = useState(estimate?.title ?? defaultTitle ?? "");
  const [rows, setRows] = useState<Row[]>(estimate ? estimate.items.map(toRow) : [{ description: "", qty: "1", price: "" }]);
  useReprice(cust, ruleKey, member, apply, setRows);
  const [taxRate, setTaxRate] = useState(String(estimate?.tax_rate ?? defaultTaxRate(business)));
  const [valid, setValid] = useState(toDateInput(estimate?.valid_until ?? addDays(new Date(), 30).toISOString()));
  const [notes, setNotes] = useState(estimate?.notes ?? "");
  const [hours, setHours] = useState(estimate?.duration_min ? String(+(estimate.duration_min / 60).toFixed(4)) : "");
  const sellablePlans = membershipPlans.filter((p) => p.active && (p.monthly_price_cents != null || p.yearly_price_cents != null));
  const savedPlanIds = readOfferedPlanIds(estimate?.offered_plan_ids);
  const [planOn, setPlanOn] = useState(savedPlanIds.length > 0);
  const [planIds, setPlanIds] = useState<string[]>(savedPlanIds);
  const [busy, setBusy] = useState(false);
  // Good / Better / Best stays in the office. The tech reviews three prices, then sends one.
  const existing = validTiers(estimate?.tiers);
  const [tierOn, setTierOn] = useState(!!existing);
  const [active, setActive] = useState<TierId>("better");
  const [tierRows, setTierRows] = useState<Record<TierId, Row[]>>(() => ({
    good: (existing?.[0].items ?? []).map(toRow), better: (existing?.[1].items ?? []).map(toRow), best: (existing?.[2].items ?? []).map(toRow),
  }));
  const [tierName, setTierName] = useState<Record<TierId, string>>({
    good: existing?.[0].name || TIER_LABEL.good, better: existing?.[1].name || TIER_LABEL.better, best: existing?.[2].name || TIER_LABEL.best,
  });
  const [tierNote, setTierNote] = useState<Record<TierId, string>>({ good: existing?.[0].summary ?? "", better: existing?.[1].summary ?? "", best: existing?.[2].summary ?? "" });
  const [hint, setHint] = useState("");
  const [hintWarn, setHintWarn] = useState(false);
  const [usedPlace, setUsedPlace] = useState("");
  const [tierImage, setTierImage] = useState<Record<TierId, string>>({
    good: existing?.[0].image ?? "", better: existing?.[1].image ?? "", best: existing?.[2].image ?? "",
  });
  const [deposit, setDeposit] = useState(estimate?.deposit_cents ? String((estimate.deposit_cents / 100).toFixed(2)) : "");
  useEffect(() => {
    setTierRows((prev) => ({ good: apply(prev.good), better: apply(prev.better), best: apply(prev.best) }));
    // apply is current for this customer and rule set. Listing it would reprice on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cust, ruleKey, member]);
  const canTiers = !estimate || ((estimate.status === "draft" || estimate.status === "sent") && !estimate.chosen_tier);
  const canOfferPlans = allows("memberships") && (!estimate || estimate.status === "draft" || estimate.status === "sent");
  const job = jobs.find((j) => j.id === (jobId || estimate?.job_id || ""));
  const place = [job?.address, leadAddress, customers.find((c) => c.id === cust)?.address].map((s) => (s ?? "").trim()).find(Boolean) ?? "";
  const region = resolveRegion(place);
  const stale = tierOn && usedPlace !== "" && place !== usedPlace;
  function fillTiers() {
    const jobText = title.trim() || (job?.title ?? "").trim();
    const result = suggestJobTiers({ jobText, address: place, priceBook: priceItems, templates: tierTemplates });
    const toRows = (t: Tier) => apply(t.items.length ? t.items.map(toRow) : [{ description: "", qty: "1", price: "" }]);
    setTierRows({ good: toRows(result.tiers[0]), better: toRows(result.tiers[1]), best: toRows(result.tiers[2]) });
    setTierName({ good: tierLabel(result.tiers[0]), better: tierLabel(result.tiers[1]), best: tierLabel(result.tiers[2]) });
    setTierNote({ good: result.tiers[0].summary, better: result.tiers[1].summary, best: result.tiers[2].summary });
    setHint(result.message);
    setHintWarn(result.source === "none" || result.tiers.some((t) => t.items.length === 0));
    setUsedPlace(place);
    setActive(result.tiers[1].items.length ? "better" : result.tiers[0].items.length ? "good" : "best");
  }
  const optionLinesFilled = TIER_IDS.some((id) => tierRows[id].some((r) => r.description.trim() || r.price));
  function toggleTiers(on: boolean) {
    // Turning options on used to refill all three and wipe the current lines. Copy those lines first.
    if (on && !optionLinesFilled) {
      const seed = rows.some((r) => r.description.trim() || r.price) ? rows : null;
      if (seed) setTierRows({ good: seed.map((r) => ({ ...r })), better: seed.map((r) => ({ ...r })), best: seed.map((r) => ({ ...r })) });
      else fillTiers();
    } else if (!on) setRows(tierRows.better.some((r) => r.description.trim()) ? tierRows.better : rows);
    setTierOn(on);
  }
  async function addOptionImage(file?: File) {
    if (!file) return;
    try {
      const photo = await resizeHousePhoto(file, 900);
      const url = URL.createObjectURL(photo.blob);
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("Could not read that image"));
        reader.readAsDataURL(photo.blob);
      });
      URL.revokeObjectURL(url);
      setTierImage((prev) => ({ ...prev, [active]: data }));
    } catch {
      toast("Could not read that image");
    }
  }

  const items = rowsToItems(tierOn ? tierRows[active] : rows);
  const totals = invoiceTotals({ items, tax_rate: parseFloat(taxRate) || 0 });

  const guard = useBlockedGuard();
  async function save() {
    if (!cust) return toast("Pick a customer");
    if (!estimate && !(await guard(customers.find((x) => x.id === cust)))) return;
    if (cust === "__new__" && !`${newFirst} ${newLast}`.trim()) return toast("Add the customer's first or last name");
    if (!title.trim()) return toast("Give the estimate a title");
    if (!tierOn && items.length === 0) return toast("Add at least one line item");
    if (tierOn && TIER_IDS.some((id) => rowsToItems(tierRows[id]).length === 0)) return toast("Each option needs at least one line item");
    const pickedPlans = planOn ? planIds.filter((id) => sellablePlans.some((p) => p.id === id)) : [];
    if (canOfferPlans && planOn && pickedPlans.length === 0) return toast("Pick at least one membership plan to offer");
    setBusy(true);
    try {
      let cid = cust;
      if (cid === "__new__") cid = (await store.saveCustomer({ first_name: newFirst.trim(), last_name: newLast.trim(), name: `${newFirst} ${newLast}`.trim(), phone: newPhone.trim(), email: "", address: "", notes: "" })).id;
      const tiers = tierOn ? TIER_IDS.map((id) => ({ id, name: tierName[id].trim() || TIER_LABEL[id], summary: tierNote[id].trim(), items: rowsToItems(tierRows[id]), ...(tierImage[id] ? { image: tierImage[id] } : {}) })) : null;
      // Until the tech sends one option, the estimate list shows the recommended price.
      // A quote already sent keeps the price the customer has.
      const recommended = tiers?.find((t) => t.id === "better")?.items ?? tiers?.[0].items;
      const locked = Boolean(estimate && (estimate.chosen_tier || estimate.status !== "draft"));
      const saveItems = !tiers || !recommended ? items : locked && estimate ? estimate.items : recommended;
      // Continue past the highest estimate already saved. 1001 is only the first number on an empty account.
      const payload = {
        // Only touched when options are on or being turned off, so older databases keep working.
        ...(tiers || estimate?.tiers ? { tiers, chosen_tier: estimate?.chosen_tier ?? null } : {}),
        ...(canOfferPlans && (planOn || savedPlanIds.length > 0) ? { offered_plan_ids: pickedPlans } : {}),
        id: estimate?.id,
        customer_id: cid,
        title: title.trim(),
        status: estimate?.status ?? "draft",
        items: saveItems,
        tax_rate: parseFloat(taxRate) || 0,
        issued_at: estimate?.issued_at ?? new Date().toISOString(),
        valid_until: fromDateInput(valid),
        notes,
        duration_min: Math.round((parseFloat(hours) || 0) * 60),
        deposit_cents: Math.max(0, Math.round((parseFloat(deposit) || 0) * 100)),
        job_id: jobId ?? estimate?.job_id ?? null,
        invoice_id: estimate?.invoice_id ?? null,
      };
      let number = estimate?.number ?? nextEstimateNumber(estimates.map((e) => e.number));
      let saved;
      try {
        saved = await store.saveRow("estimates", { ...payload, number });
      } catch (err) {
        if (estimate || (err as { code?: string })?.code !== "23505") throw err;
        const fresh = await store.listRows("estimates");
        number = nextEstimateNumber(fresh.map((e) => e.number));
        saved = await store.saveRow("estimates", { ...payload, number });
      }
      await refresh();
      toast(estimate ? "Estimate updated" : "Estimate created");
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast(errMsg(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={estimate ? `Edit estimate #${estimate.number}` : "New estimate"} onClose={onClose}>
      <div className="stack">
        <FlagBanner c={customers.find((x) => x.id === cust)} />
        {!estimate && (
          <Field label="Customer">
            <select className="select" value={cust} onChange={(e) => setCust(e.target.value)}>
              <option value="__new__">+ New customer</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </Field>
        )}
        {!estimate && cust === "__new__" && (
          <div className="grid2 stack-sm">
            <Field label="First name"><input className="input" value={newFirst} onChange={(e) => setNewFirst(e.target.value)} placeholder="Jane" /></Field>
            <Field label="Last name"><input className="input" value={newLast} onChange={(e) => setNewLast(e.target.value)} placeholder="Smith" /></Field>
            <Field label="Phone"><input className="input" type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="(916) 555-0100" /></Field>
          </div>
        )}
        {!estimate && <TemplatePicker kind="estimate" onPick={(t) => { setTitle(t.title || t.name); setRows(apply(t.items.map(toRow))); setNotes(t.notes); }} />}
        {member && <div className="notice">Member pricing is on for this customer. Price book items use the membership price.</div>}
        <Field label="Title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Replace 3-ton AC condenser" />
        </Field>
        {canTiers && (
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={tierOn} onChange={(e) => toggleTiers(e.target.checked)} />
            <span><b>Offer Good / Better / Best options</b><span className="small muted"> Fills in three prices for this job and the customer's area. You edit them, then send one. The customer only sees that one.</span></span>
          </label>
        )}
        {tierOn ? (
          <>
            <div className="chips wrap">
              {TIER_IDS.map((id) => <button key={id} type="button" className={`chip${active === id ? " on" : ""}`} onClick={() => setActive(id)}>{tierName[id] || TIER_LABEL[id]} · {money(invoiceTotals({ items: rowsToItems(tierRows[id]), tax_rate: parseFloat(taxRate) || 0 }).total)}</button>)}
            </div>
            <button type="button" className="btn sm" onClick={() => { void (async () => { if (!optionLinesFilled || await ask({ title: "Replace these prices?", message: "Replace the current Good, Better, and Best lines with a new suggestion?", confirmLabel: "Replace lines", cancelLabel: "Keep current lines" })) fillTiers(); })(); }}>Re-suggest</button>
            {hint && <div className={`notice${hintWarn ? " warn" : ""}`}>{hint}{stale ? " The address changed. Tap Re-suggest to update prices." : ""}</div>}
            {can("templates") && <Link to="/templates" className="small" style={{ color: "var(--brand)" }}>Edit Good / Better / Best templates</Link>}
            <Field label={`${TIER_LABEL[active]} name`}>
              <input className="input" value={tierName[active]} onChange={(e) => setTierName({ ...tierName, [active]: e.target.value })} />
            </Field>
            <Field label="Short description">
              <input className="input" value={tierNote[active]} onChange={(e) => setTierNote({ ...tierNote, [active]: e.target.value })} placeholder={TIER_SUMMARY[active]} />
            </Field>
            <Field label={`${TIER_LABEL[active]} photo`}>
              {tierImage[active] && <img src={tierImage[active]} alt="" style={{ maxWidth: "100%", maxHeight: 160, objectFit: "contain", borderRadius: 8 }} />}
              <input type="file" accept="image/*" onChange={(e) => { const file = e.target.files?.[0]; if (file) void addOptionImage(file); }} />
              {tierImage[active] && <button type="button" className="btn sm" onClick={() => setTierImage({ ...tierImage, [active]: "" })}>Remove photo</button>}
            </Field>
            <LineItemsEditor rows={tierRows[active]} setRows={(r) => setTierRows({ ...tierRows, [active]: r })} adjust={apply} />
          </>
        ) : (
          <LineItemsEditor rows={rows} setRows={setRows} adjust={apply} />
        )}
        <DurationField label="How long will the job take? (used for online booking)" value={hours} onChange={setHours} />
        <PriceGuide title={title} items={items} estimateId={estimate?.id} state={region.ok ? region.state : undefined} />
        <div className="grid2 stack-sm">
          <Field label="Tax rate %"><input className="input" inputMode="decimal" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} /></Field>
          <Field label="Valid until"><input className="input" type="date" value={valid} onChange={(e) => setValid(e.target.value)} /></Field>
          <Field label="Deposit ($)"><input className="input" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} placeholder="0.00" /></Field>
        </div>
        <Field label="Notes for the customer">
          <textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Scope of work, warranty and payment terms" />
        </Field>
        {canOfferPlans && (
          <div className="stack" style={{ gap: 8 }}>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={planOn} onChange={(e) => {
                const on = e.target.checked;
                setPlanOn(on);
                if (on && planIds.length === 0) setPlanIds(sellablePlans.map((p) => p.id));
              }} />
              <span><b>Offer membership / Care Plan options</b><div className="small muted">The customer sees these plans on the quote and can join. Joining is optional.</div></span>
            </label>
            {planOn && sellablePlans.length === 0 && (
              <div className="notice">Add an active membership plan first. <Link to="/memberships" style={{ color: "var(--brand)" }}>Open Memberships</Link></div>
            )}
            {planOn && sellablePlans.length > 0 && (
              <div className="chips wrap">
                {sellablePlans.map((p) => {
                  const on = planIds.includes(p.id);
                  return (
                    <button key={p.id} type="button" className={`chip${on ? " on" : ""}`} onClick={() => setPlanIds(on ? planIds.filter((id) => id !== p.id) : [...planIds, p.id])}>
                      {p.name}{offeredPlanPriceLabel(p, money) ? ` · ${offeredPlanPriceLabel(p, money)}` : ""}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="totals" style={{ marginTop: 0 }}>
          <MemberSavingsLine items={items} />
          <div className="t muted"><span>Subtotal</span><span className="num">{money(totals.subtotal)}</span></div>
          <div className="t muted"><span>Tax</span><span className="num">{money(totals.tax)}</span></div>
          <div className="t grand"><span>{tierOn ? `Total (${TIER_LABEL[active]})` : "Total"}</span><span className="num">{money(totals.total)}</span></div>
        </div>
        <button className="btn primary block" onClick={save} disabled={busy}>{busy ? "Saving..." : estimate ? "Save estimate" : "Create estimate"}</button>
      </div>
    </Sheet>
  );
}
