import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useData } from "../lib/app";
import { hasSupabase, supabase } from "../lib/supabase";
import { money } from "../lib/money";
import { fmtDate } from "../lib/dates";
import { errMsg } from "../lib/errors";
import { billedPriceCents, clearOrphanIntro, compactDollars, introAlreadyUsed, introDiscount, introEndsAt, membershipBadgeTone, membershipInFilter, membershipSearchParts, membershipSignupText, planIntroSummary, renewalTerms, serializePlanIntro, statusLabel, validatePlanIntro, type MembershipListFilter } from "../lib/membership";
import { earlyCancelQuote } from "../../supabase/functions/_shared/membershipVisit";
import { managePlanUrl } from "../lib/publicLinks";
import { quoTextingOn } from "../lib/integrationCard";
import { centsToStr, strToCents } from "../components/LineItems";
import SearchBox, { searchHit } from "../components/SearchBox";
import { sendFromQuo, smsHref } from "../components/CustomerText";
import { Field, Icon, Sheet, Spinner, useConfirm, useToast } from "../components/ui";
import ReportList from "../components/ReportList";
import type { Membership, MembershipPayment, MembershipPlan, MembershipPriceRule, PriceCategory } from "../lib/types";

const CATS: PriceCategory[] = ["Service", "Labor", "Material", "Equipment"];

interface DraftRule {
  key: string;
  kind: "item" | "category";
  price_item_id: string;
  category: PriceCategory | "";
  member_price: string;
  percent: string;
}

function blankRule(): DraftRule {
  return { key: crypto.randomUUID(), kind: "item", price_item_id: "", category: "", member_price: "", percent: "10" };
}

function priceOrNull(raw: string): number | null {
  if (!raw.trim()) return null;
  return strToCents(raw);
}

async function callMembership(body: object): Promise<{ url?: string; status?: string; cancel_at_period_end?: boolean; current_period_end?: string | null; amount_cents?: number; refunded_cents?: number; refund_cents?: number; fully_refunded?: boolean; cancel_error?: string | null }> {
  if (!supabase) throw new Error("Not signed in");
  const { data, error } = await supabase.functions.invoke("membership-manage", { body });
  if (error) {
    let message = "";
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) message = (await ctx.json()).error ?? "";
    } catch { /* the generic message is enough */ }
    throw new Error(message || error.message);
  }
  if (data && typeof data === "object" && "error" in data && data.error) throw new Error(String(data.error));
  return (data ?? {}) as { url?: string };
}

function PlanForm({ plan, rules, onClose }: { plan?: MembershipPlan; rules: MembershipPriceRule[]; onClose(): void }) {
  const { store, priceItems, memberships, jobTypes, refresh } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [f, setF] = useState({
    name: plan?.name ?? "",
    description: plan?.description ?? "",
    perks: plan?.perks ?? "",
    monthly: plan?.monthly_price_cents != null ? centsToStr(plan.monthly_price_cents) : "",
    yearly: plan?.yearly_price_cents != null ? centsToStr(plan.yearly_price_cents) : "",
    monthlyIntro: plan?.monthly_intro_price_cents != null ? centsToStr(plan.monthly_intro_price_cents) : "",
    monthlyIntroMonths: plan?.monthly_intro_months ? String(plan.monthly_intro_months) : "12",
    yearlyIntro: plan?.yearly_intro_price_cents != null ? centsToStr(plan.yearly_intro_price_cents) : "",
    active: plan?.active !== false,
    visits: plan?.include_visits ?? false,
    visit_title: plan?.visit_title ?? "",
    visit_job_type_id: plan?.visit_job_type_id ?? "",
    minimum_months: plan?.minimum_months ? String(plan.minimum_months) : "",
    early_cancel_mode: plan?.early_cancel_mode === "flat" || plan?.early_cancel_mode === "remaining" ? plan.early_cancel_mode : "none",
    early_cancel_flat: plan?.early_cancel_flat_cents ? centsToStr(plan.early_cancel_flat_cents) : "",
    interval: String(plan?.visit_interval_months ?? 12),
    visit_price: centsToStr(plan?.visit_price_cents ?? 0),
  });
  const [drafts, setDrafts] = useState<DraftRule[]>(() => {
    const mine = plan ? rules.filter((r) => r.plan_id === plan.id) : [];
    if (!mine.length) return [];
    return mine.map((r) => ({
      key: r.id,
      kind: r.kind,
      price_item_id: r.price_item_id ?? "",
      category: (r.category ?? "") as PriceCategory | "",
      member_price: r.member_price_cents != null ? centsToStr(r.member_price_cents) : "",
      percent: r.percent_off != null ? String(r.percent_off) : "10",
    }));
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    const next = { ...f, [k]: e.target.value };
    setF(k === "monthly" || k === "yearly" ? { ...next, ...clearOrphanIntro(next) } : next);
  };
  const introError = validatePlanIntro(f);
  const introPreview = planIntroSummary({
    name: f.name,
    monthly_price_cents: priceOrNull(f.monthly),
    yearly_price_cents: priceOrNull(f.yearly),
    monthly_intro_price_cents: priceOrNull(f.monthlyIntro),
    monthly_intro_months: f.monthlyIntroMonths.trim() ? Math.floor(Number(f.monthlyIntroMonths)) : 12,
    yearly_intro_price_cents: priceOrNull(f.yearlyIntro),
  });

  async function save() {
    const name = f.name.trim();
    const monthly = priceOrNull(f.monthly);
    const yearly = priceOrNull(f.yearly);
    if (!name) return toast("Name the membership");
    if (monthly == null && yearly == null) return toast("Add a monthly price, a yearly price, or both");
    if ((monthly != null && monthly < 50) || (yearly != null && yearly < 50)) return toast("The smallest charge is $0.50");
    const introProblem = validatePlanIntro(f);
    if (introProblem) return toast(introProblem);
    const introSaved = serializePlanIntro(f);
    if (f.visits && !f.visit_title.trim()) return toast("Name the included visit");
    const minimum = f.minimum_months.trim() ? Math.floor(Number(f.minimum_months)) : null;
    if (minimum != null && (!Number.isFinite(minimum) || minimum < 1 || minimum > 36)) return toast("Minimum term is 1 to 36 months");
    if (minimum != null && monthly == null) return toast("A minimum term is for a monthly price");
    const feeMode: "none" | "flat" | "remaining" = minimum != null && (f.early_cancel_mode === "flat" || f.early_cancel_mode === "remaining") ? f.early_cancel_mode : "none";
    const feeFlat = feeMode === "flat" ? strToCents(f.early_cancel_flat) : null;
    if (feeMode === "flat" && (feeFlat == null || feeFlat < 50)) return toast("The early-cancel fee is at least $0.50");
    const cleaned: { kind: "item" | "category"; price_item_id: string | null; category: PriceCategory | null; member_price_cents: number | null; percent_off: number | null }[] = [];
    for (const d of drafts) {
      if (d.kind === "item") {
        if (!d.price_item_id) return toast("Pick a price book item for each fixed price");
        const cents = strToCents(d.member_price);
        if (cents < 0) return toast("Member price can't be negative");
        cleaned.push({ kind: "item", price_item_id: d.price_item_id, category: null, member_price_cents: cents, percent_off: null });
      } else {
        if (!d.category) return toast("Pick a category for each percent off");
        const pct = parseFloat(d.percent);
        if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return toast("Percent off must be between 0 and 100");
        cleaned.push({ kind: "category", price_item_id: null, category: d.category, member_price_cents: null, percent_off: pct });
      }
    }
    try {
      const saved = await store.saveRow("membership_plans", {
        id: plan?.id,
        name,
        description: f.description.trim(),
        perks: f.perks.trim(),
        monthly_price_cents: monthly,
        yearly_price_cents: yearly,
        monthly_intro_price_cents: introSaved.monthly_intro_price_cents,
        monthly_intro_months: introSaved.monthly_intro_months,
        yearly_intro_price_cents: introSaved.yearly_intro_price_cents,
        active: f.active,
        include_visits: f.visits,
        visit_title: f.visit_title.trim(),
        visit_interval_months: f.visits ? Number(f.interval) : null,
        visit_price_cents: strToCents(f.visit_price),
        visit_job_type_id: f.visit_job_type_id || null,
        minimum_months: minimum,
        early_cancel_mode: feeMode,
        early_cancel_flat_cents: feeMode === "flat" ? feeFlat : null,
      });
      const previous = rules.filter((r) => r.plan_id === saved.id);
      for (const old of previous) await store.deleteRow("membership_price_rules", old.id);
      for (const rule of cleaned) await store.saveRow("membership_price_rules", { plan_id: saved.id, ...rule });
      await refresh();
      toast("Membership saved");
      onClose();
    } catch (e) { toast(errMsg(e, "Could not save the membership.")); }
  }

  return (
    <Sheet title={plan ? "Edit membership" : "New membership"} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} placeholder="Care Plan" /></Field>
        <Field label="Description"><textarea className="textarea" value={f.description} onChange={set("description")} placeholder="What the customer is joining" /></Field>
        <Field label="Perks, one per line"><textarea className="textarea" value={f.perks} onChange={set("perks")} placeholder={"Priority scheduling\nAnnual inspection included"} /></Field>
        <div className="grid2 stack-sm">
          <Field label="Monthly price ($)"><input className="input" inputMode="decimal" value={f.monthly} onChange={set("monthly")} placeholder="15.00" /></Field>
          <Field label="Yearly price ($)"><input className="input" inputMode="decimal" value={f.yearly} onChange={set("yearly")} placeholder="159.00" /></Field>
        </div>
        <div className="card stack" style={{ margin: 0 }}>
          <div className="bold">First-year intro price (optional)</div>
          <div className="small muted">Charge a lower price for the first year, then the regular price. Leave blank to skip the intro.</div>
          {f.monthly.trim() && (
            <div className="grid2 stack-sm">
              <Field label="Monthly intro ($)"><input className="input" inputMode="decimal" value={f.monthlyIntro} onChange={set("monthlyIntro")} placeholder="9.95" /></Field>
              <Field label="Intro months"><input className="input" inputMode="numeric" value={f.monthlyIntroMonths} onChange={set("monthlyIntroMonths")} placeholder="12" /></Field>
            </div>
          )}
          {f.yearly.trim() && (
            <Field label="Yearly intro ($)"><input className="input" inputMode="decimal" value={f.yearlyIntro} onChange={set("yearlyIntro")} placeholder="99.00" /></Field>
          )}
          {introError && (f.monthlyIntro.trim() || f.yearlyIntro.trim()) && <div className="small" style={{ color: "var(--bad)" }}>{introError}</div>}
          {introPreview && !introError && <div className="small">{introPreview}</div>}
        </div>
        <div className="small muted">Leave a price blank to offer only the other one. The card on file is charged automatically and the membership renews until the customer cancels.</div>
        {f.monthly.trim() && (
          <div className="card stack" style={{ margin: 0 }}>
            <div className="bold">Commitment</div>
            <div className="small muted">Optional for a monthly price. The customer agrees at checkout. This is copied onto the membership when they join, so changing it later does not change members who already joined.</div>
            <Field label="Minimum months">
              <input className="input" inputMode="numeric" value={f.minimum_months} onChange={set("minimum_months")} placeholder="None" />
            </Field>
            <Field label="Early-cancel fee">
              <select className="select" value={f.early_cancel_mode} onChange={set("early_cancel_mode")}>
                <option value="none">None. Online cancel stays blocked until the term ends</option>
                <option value="flat">Flat amount, charged to the card on file</option>
                <option value="remaining">Months left times the monthly price</option>
              </select>
            </Field>
            {f.early_cancel_mode === "flat" && <Field label="Flat fee ($)"><input className="input" inputMode="decimal" value={f.early_cancel_flat} onChange={set("early_cancel_flat")} placeholder="49.00" /></Field>}
            <div className="small muted">{f.minimum_months.trim() ? "With no fee, they cannot cancel online until the term ends. You can still cancel it. A partial month counts as one month. After the term it continues month to month." : "Leave the months blank for no commitment. Set the months to turn on the fee."}</div>
          </div>
        )}
        <label className="check-row"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Offer this plan to customers</label>
        <label className="check-row"><input type="checkbox" checked={f.visits} onChange={(e) => setF({ ...f, visits: e.target.checked })} /> Include scheduled visits</label>
        {f.visits && (
          <>
            <Field label="Visit job title"><input className="input" value={f.visit_title} onChange={set("visit_title")} placeholder="Annual plumbing inspection" /></Field>
            <div className="grid2 stack-sm">
              <Field label="Every"><select className="select" value={f.interval} onChange={set("interval")}>{[1, 3, 6, 12].map((m) => <option key={m} value={m}>{m} month{m > 1 ? "s" : ""}</option>)}</select></Field>
              <Field label="Price per visit ($)"><input className="input" inputMode="decimal" value={f.visit_price} onChange={set("visit_price")} placeholder="0.00" /></Field>
            </div>
            <div className="small muted">A service plan is created for the customer when they join. $0 means the visit is included.</div>
          </>
        )}
        <Field label="Yearly visit job type">
          <select className="select" value={f.visit_job_type_id} onChange={set("visit_job_type_id")}>
            <option value="">No automatic visit</option>
            {jobTypes.filter((t) => t.active !== false).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <div className="small muted">When they become a member, one unscheduled job of this type is created each membership year. The service plan above still works on its own.</div>
        <div className="bold small">Member pricing</div>
        <div className="small muted">A fixed price for one price book item, or a percent off a whole category. An item price wins when both match. Estimates and invoices pick it up for active members.</div>
        {drafts.map((d, i) => (
          <div key={d.key} className="card stack" style={{ margin: 0 }}>
            <div className="row between">
              <select className="select" value={d.kind} onChange={(e) => setDrafts(drafts.map((x, k) => k === i ? { ...x, kind: e.target.value as DraftRule["kind"] } : x))}>
                <option value="item">Fixed price for an item</option>
                <option value="category">Percent off a category</option>
              </select>
              <button className="btn sm" type="button" onClick={() => setDrafts(drafts.filter((_, k) => k !== i))}>Remove</button>
            </div>
            {d.kind === "item" ? (
              <div className="grid2 stack-sm">
                <Field label="Price book item">
                  <select className="select" value={d.price_item_id} onChange={(e) => setDrafts(drafts.map((x, k) => k === i ? { ...x, price_item_id: e.target.value } : x))}>
                    <option value="">Choose</option>
                    {priceItems.map((item) => <option key={item.id} value={item.id}>{item.name} · {money(item.unit_cents)}</option>)}
                  </select>
                </Field>
                <Field label="Member price ($)"><input className="input" inputMode="decimal" value={d.member_price} onChange={(e) => setDrafts(drafts.map((x, k) => k === i ? { ...x, member_price: e.target.value } : x))} placeholder="39.00" /></Field>
              </div>
            ) : (
              <div className="grid2 stack-sm">
                <Field label="Category">
                  <select className="select" value={d.category} onChange={(e) => setDrafts(drafts.map((x, k) => k === i ? { ...x, category: e.target.value as PriceCategory } : x))}>
                    <option value="">Choose</option>
                    {CATS.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </Field>
                <Field label="Percent off"><input className="input" inputMode="decimal" value={d.percent} onChange={(e) => setDrafts(drafts.map((x, k) => k === i ? { ...x, percent: e.target.value } : x))} /></Field>
              </div>
            )}
          </div>
        ))}
        <button className="btn sm" type="button" onClick={() => setDrafts([...drafts, blankRule()])}>+ Add pricing rule</button>
        <button className="btn primary block" type="button" onClick={() => void save()}>Save membership</button>
        {plan && (
          <button className="btn danger block" type="button" onClick={async () => {
            const open = memberships.some((m) => m.plan_id === plan.id && m.status !== "canceled");
            if (open) return toast("Cancel members on this plan before deleting it.");
            if (!(await ask({ title: "Delete this membership?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true }))) return;
            try {
              for (const rule of rules.filter((r) => r.plan_id === plan.id)) await store.deleteRow("membership_price_rules", rule.id);
              await store.deleteRow("membership_plans", plan.id);
              await refresh();
              onClose();
            } catch (e) { toast(errMsg(e, "Could not delete the membership.")); }
          }}>Delete</button>
        )}
      </div>
    </Sheet>
  );
}

function EnrollForm({ customerId, onClose }: { customerId: string; onClose(): void }) {
  const { store, customers, membershipPlans, memberships, plans, business, refresh, allows } = useData();
  const toast = useToast();
  const live = hasSupabase && store.mode === "supabase";
  const quoOn = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  const offered = membershipPlans.filter((p) => p.active && (p.monthly_price_cents != null || p.yearly_price_cents != null));
  const [cust, setCust] = useState(customerId || customers[0]?.id || "");
  const [planId, setPlanId] = useState(offered[0]?.id ?? "");
  const plan = offered.find((p) => p.id === planId);
  const [interval, setInterval] = useState<"month" | "year">(plan?.yearly_price_cents != null ? "year" : "month");
  const [servicePlanId, setServicePlanId] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const customer = customers.find((c) => c.id === cust);
  const theirs = plans.filter((p) => p.customer_id === cust);
  const cents = interval === "year" ? plan?.yearly_price_cents : plan?.monthly_price_cents;
  const introUsed = Boolean(plan && introAlreadyUsed(memberships.filter((m) => m.customer_id === cust), plan.id));
  const intro = plan && !introUsed ? introDiscount(plan, interval) : null;
  const already = memberships.find((m) => m.customer_id === cust && m.status !== "canceled");
  useEffect(() => { setUrl(""); }, [cust, planId, interval, servicePlanId]);

  async function send(email: boolean): Promise<string> {
    if (!cust || !plan || cents == null) { toast("Pick a customer and a price"); return ""; }
    if (already && already.status !== "incomplete") { toast("Cancel their current membership before starting another."); return ""; }
    setBusy(true);
    try {
      if (!live) {
        let linked = servicePlanId || null;
        if (plan.include_visits && !linked) {
          const sp = await store.saveRow("service_plans", {
            customer_id: cust, name: plan.name, visit_title: plan.visit_title || plan.name, price_cents: plan.visit_price_cents,
            interval_months: plan.visit_interval_months || 12,
            next_visit: new Date(Date.now() + (plan.visit_interval_months || 12) * 30 * 86400000).toISOString().slice(0, 10),
            status: "active", notes: "Included with membership",
          });
          linked = sp.id;
        }
        await store.saveRow("memberships", {
          customer_id: cust, plan_id: plan.id, status: "active", interval, price_cents: cents, cancel_at_period_end: false,
          intro_price_cents: intro?.active ? intro.introPriceCents : null,
          intro_months: intro?.active ? intro.introMonths : null,
          intro_ends_at: intro?.active ? introEndsAt(new Date().toISOString(), interval, intro.introMonths) : null,
          current_period_end: new Date(Date.now() + (interval === "year" ? 365 : 30) * 86400000).toISOString(),
          service_plan_id: linked,
        });
        await refresh();
        toast("Sample member added. The demo does not charge a card.");
        onClose();
        return "";
      }
      if (!business.stripe_connected) { toast("Connect Stripe in Integrations first"); return ""; }
      const result = await callMembership({ action: "checkout", customer_id: cust, plan_id: plan.id, interval, service_plan_id: servicePlanId || undefined, send_email: email });
      if (!result.url) throw new Error("Stripe did not return a signup link");
      setUrl(result.url);
      if (email) toast(customer?.email ? `Signup email sent to ${customer.email}` : "No email on file. Copy the link instead.");
      await refresh();
      return result.url;
    } catch (e) { toast(errMsg(e, "Could not start signup.")); return ""; }
    finally { setBusy(false); }
  }

  async function copyLink() {
    const link = url || await send(false);
    if (!link) return;
    try { await navigator.clipboard.writeText(link); toast("Signup link copied"); } catch { toast("Copy the link below"); }
  }

  async function textLink(fromQuo: boolean) {
    if (!customer?.phone) return toast("Add a phone number on the customer to text the signup link.");
    const link = url || await send(false);
    if (!link || cents == null || !plan) return;
    const body = membershipSignupText({
      customerName: customer.name, businessName: business.name, planName: plan.name, priceCents: cents, interval, url: link, introPriceCents: intro?.introPriceCents, introMonths: intro?.introMonths,
    });
    if (!fromQuo) {
      window.location.href = smsHref(customer.phone, body);
      toast("Messages opened on this phone.");
      return;
    }
    setBusy(true);
    try {
      const r = await sendFromQuo(customer.phone, body);
      if (!r.sent) return toast(r.reason ?? "Text did not send");
      toast("Signup text sent from your Quo number");
    } catch (e) { toast(errMsg(e, "Could not send the text.")); }
    finally { setBusy(false); }
  }

  return (
    <Sheet title="Enroll a customer" onClose={onClose}>
      <div className="stack">
        {!live && <div className="notice">This is a sample. On a live account the customer enters their card on Stripe, and the membership renews until they cancel.</div>}
        {live && !business.stripe_connected && (
          <div className="notice">Connect Stripe before anyone can join. The charge goes to your Stripe account. Quorra does not take a fee on it. <Link to="/integrations">Connect Stripe</Link></div>
        )}
        <Field label="Customer">
          <select className="select" value={cust} onChange={(e) => { setCust(e.target.value); setServicePlanId(""); }}>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Membership">
          <select className="select" value={planId} onChange={(e) => {
            const next = offered.find((p) => p.id === e.target.value);
            setPlanId(e.target.value);
            if (next?.yearly_price_cents == null) setInterval("month");
            else if (next?.monthly_price_cents == null) setInterval("year");
          }}>
            {offered.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        {plan && (
          <div className="row wrap">
            {plan.monthly_price_cents != null && <button type="button" className={`chip${interval === "month" ? " on" : ""}`} onClick={() => setInterval("month")}>{!introUsed && introDiscount(plan, "month").active ? `${money(introDiscount(plan, "month").introPriceCents!)} / month` : `${money(plan.monthly_price_cents)} / month`}</button>}
            {plan.yearly_price_cents != null && <button type="button" className={`chip${interval === "year" ? " on" : ""}`} onClick={() => setInterval("year")}>{!introUsed && introDiscount(plan, "year").active ? `${money(introDiscount(plan, "year").introPriceCents!)} first year` : `${money(plan.yearly_price_cents)} / year`}</button>}
          </div>
        )}
        {cents != null && plan && <div className="notice">{renewalTerms({ planName: plan.name, priceCents: cents, interval, minimumMonths: interval === "month" ? plan.minimum_months : null, earlyCancelMode: plan.early_cancel_mode, earlyCancelFlatCents: plan.early_cancel_flat_cents, introPriceCents: intro?.introPriceCents, introMonths: intro?.introMonths })}</div>}
        {theirs.length > 0 && (
          <Field label="Attach an existing service plan">
            <select className="select" value={servicePlanId} onChange={(e) => setServicePlanId(e.target.value)}>
              <option value="">{plan?.include_visits ? "Create the included visits when they pay" : "None"}</option>
              {theirs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        )}
        {already && already.status !== "incomplete" && <div className="notice">This customer already has a membership ({statusLabel(already.status, already.cancel_at_period_end, already.current_period_end)}). Cancel it before starting another.</div>}
        <div className="row wrap">
          <button className="btn primary" type="button" disabled={busy || (live && !business.stripe_connected)} onClick={() => void (live ? copyLink() : send(false))}>{live ? "Copy signup link" : "Add sample member"}</button>
          {live && <button className="btn" type="button" disabled={busy || !business.stripe_connected || !customer?.email} onClick={() => void send(true)}>Email signup link</button>}
          {live && quoOn && <button className="btn" type="button" disabled={busy || !business.stripe_connected || !customer?.phone} onClick={() => void textLink(true)}>Text from Quo</button>}
          {live && <button className="btn" type="button" disabled={busy || !business.stripe_connected || !customer?.phone} onClick={() => void textLink(false)}>{quoOn ? "Text from my phone" : "Text signup link"}</button>}
        </div>
        {live && !customer?.phone && <div className="small muted">Add a phone number on the customer to text the signup link.</div>}
        {live && customer?.phone && !quoOn && <div className="small muted">Quo is not connected. Text signup link opens Messages on this phone. Connect Quo under Integrations to send from your business number.</div>}
        {live && customer?.phone && quoOn && <div className="small muted">Text from Quo uses {business.quo_phone_number}. If they replied STOP, Quo will not deliver it until they text START.</div>}
        {url && <div className="small" style={{ overflowWrap: "anywhere" }}>{url}</div>}
      </div>
    </Sheet>
  );
}

const MEMBER_FILTERS: [MembershipListFilter, string][] = [
  ["open", "Open"],
  ["active", "Active"],
  ["past_due", "Past due"],
  ["incomplete", "Incomplete"],
  ["canceled", "Canceled"],
  ["all", "All"],
];

function paymentsFor(id: string, rows: MembershipPayment[]): MembershipPayment[] {
  return rows.filter((p) => p.membership_id === id).sort((a, b) => b.paid_at.localeCompare(a.paid_at));
}

function RefundForm({ membership, payments, onClose }: { membership: Membership; payments: MembershipPayment[]; onClose(): void }) {
  const { refresh, customerById } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const latest = payments[0];
  const remaining = latest ? Math.max(0, latest.amount_cents - latest.refunded_cents) : null;
  const [amount, setAmount] = useState(remaining != null && remaining > 0 ? centsToStr(remaining) : "");
  const [alsoCancel, setAlsoCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const name = customerById(membership.customer_id)?.name ?? "this customer";

  async function refund() {
    const cents = amount.trim() ? strToCents(amount) : null;
    if (cents != null && cents < 1) return toast("Enter a refund of at least $0.01.");
    if (remaining != null && cents != null && cents > remaining) return toast("That is more than the amount left to refund.");
    const shown = cents == null ? (remaining != null ? money(remaining) : "the full remaining amount") : money(cents);
    const fullNow = membership.status !== "active" || cents == null || (remaining != null && cents >= remaining);
    const cancelNote = !alsoCancel || membership.status === "canceled" ? "" : fullNow
      ? " The membership ends now, and member pricing stops today."
      : " This is a partial refund, so renewal stops at the end of the paid period.";
    if (!(await ask({
      title: alsoCancel && membership.status !== "canceled" ? "Refund and cancel?" : "Refund this payment?",
      message: `Refund ${shown} to the card that paid ${name}'s latest membership charge. The money comes out of your Stripe balance. This cannot be undone from Dispatch.${cancelNote}`,
      confirmLabel: alsoCancel && membership.status !== "canceled" ? "Refund and cancel" : "Refund",
      danger: true,
    }))) return;
    setBusy(true);
    try {
      const result = await callMembership({
        action: "refund",
        membership_id: membership.id,
        ...(cents != null ? { amount_cents: cents } : {}),
        cancel: alsoCancel && membership.status !== "canceled",
      });
      await refresh();
      const back = result.refund_cents != null ? money(result.refund_cents) : shown;
      let msg = `Refunded ${back}`;
      if (result.cancel_error) msg += `. ${result.cancel_error}`;
      else if (alsoCancel && membership.status !== "canceled") msg += result.status === "canceled" ? ". Membership canceled." : ". It will cancel at the end of the period.";
      toast(msg);
      onClose();
    } catch (e) { toast(errMsg(e, "Could not refund the membership.")); }
    finally { setBusy(false); }
  }

  return (
    <Sheet title="Refund membership payment" onClose={onClose}>
      <div className="stack">
        <div className="small muted">This refunds the latest paid charge for {name}. Enter a smaller amount for a partial refund. Stripe's fee on the original charge is not returned.</div>
        {latest ? (
          <div className="notice">
            Latest charge {money(latest.amount_cents)} on {fmtDate(latest.paid_at)}
            {latest.refunded_cents > 0 ? `. Already refunded ${money(latest.refunded_cents)}.` : "."}
            {remaining != null && remaining > 0 ? ` ${money(remaining)} left.` : ""}
          </div>
        ) : (
          <div className="notice">No charge is saved here yet. This still refunds the latest paid invoice on your Stripe account. Leave the amount blank for the full charge.</div>
        )}
        <Field label="Amount to refund ($)">
          <input className="input" data-nodirty inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Full refund" />
        </Field>
        <div className="small muted">Clear the amount to refund whatever is left on that charge.</div>
        {membership.status !== "canceled" && (
          <label className="check-row">
            <input type="checkbox" data-nodirty checked={alsoCancel} onChange={(e) => setAlsoCancel(e.target.checked)} />
            Refund and cancel
          </label>
        )}
        {alsoCancel && membership.status !== "canceled" && <div className="small muted">{membership.status === "active" && amount.trim() && (remaining == null || strToCents(amount) < remaining) ? "A partial refund keeps the membership until the end of the paid period. Member pricing stays until then." : "A refund of the full remaining charge cancels the membership now. Member pricing stops today."}</div>}
        <button className="btn danger block" type="button" disabled={busy || remaining === 0} onClick={() => void refund()}>{busy ? "Refunding..." : alsoCancel && membership.status !== "canceled" ? "Refund and cancel" : "Refund"}</button>
      </div>
    </Sheet>
  );
}

export default function Memberships() {
  const { loading, store, business, customers, membershipPlans, membershipRules, memberships, membershipPayments, jobReports, customerById, refresh, me, roleReady } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [params] = useSearchParams();
  const [edit, setEdit] = useState<MembershipPlan | "new" | null>(null);
  const [enroll, setEnroll] = useState<string | null>(params.get("customer"));
  const [refundFor, setRefundFor] = useState<Membership | null>(null);
  const [cardsFor, setCardsFor] = useState<Membership | null>(null);
  const [feeFor, setFeeFor] = useState<Membership | null>(null);
  const [chargeFee, setChargeFee] = useState(false);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<MembershipListFilter>("open");
  const live = hasSupabase && store.mode === "supabase";
  const manage = managePlanUrl(business.lead_key, business.portal_slug);
  const canRefund = live && roleReady && me.isOwner;
  useEffect(() => { const id = params.get("customer"); if (id) setEnroll(id); }, [params]);

  const shown = useMemo(() => {
    const rank = (s: string) => (s === "active" ? 0 : s === "past_due" ? 1 : s === "incomplete" ? 2 : 3);
    return memberships
      .filter((m) => membershipInFilter(m.status, filter))
      .filter((m) => {
        const customer = customerById(m.customer_id);
        const plan = membershipPlans.find((p) => p.id === m.plan_id);
        return searchHit(q, membershipSearchParts({
          name: customer?.name,
          email: customer?.email,
          phone: customer?.phone,
          plan: plan?.name,
          status: statusLabel(m.status, m.cancel_at_period_end, m.current_period_end),
        }), m.price_cents);
      })
      .sort((a, b) => rank(a.status) - rank(b.status));
  }, [memberships, filter, q, customerById, membershipPlans]);

  if (loading) return <Spinner />;
  const active = memberships.filter((m) => m.status === "active");
  const recurring = active.reduce((s, m) => s + (m.interval === "year" ? m.price_cents : m.price_cents * 12), 0);

  async function finishCancel(m: Membership, charge: boolean) {
    try {
      if (live) await callMembership({ action: "cancel", membership_id: m.id, charge_fee: charge });
      else await store.saveRow("memberships", { ...m, status: "canceled", cancel_at_period_end: false });
      await refresh();
      setFeeFor(null);
      if (!live && charge) toast("The sample does not charge a card. The membership is marked canceled with no fee.");
      else toast(charge ? "Early-cancel fee charged. Membership will cancel." : m.status === "active" ? `Membership will cancel on ${m.current_period_end ? fmtDate(m.current_period_end) : "the renewal date"}` : "Membership canceled");
    } catch (e) { toast(errMsg(e, "Could not cancel the membership.")); }
  }

  async function cancel(m: Membership) {
    const quote = earlyCancelQuote({
      mode: m.early_cancel_mode,
      flatCents: m.early_cancel_flat_cents,
      monthlyPriceCents: m.price_cents,
      minimumTermEndsAt: m.minimum_term_ends_at,
      introPriceCents: m.intro_price_cents,
      introEndsAt: m.intro_ends_at,
    });
    if (quote.state === "fee") {
      setChargeFee(false);
      setFeeFor(m);
      return;
    }
    const when = m.current_period_end ? fmtDate(m.current_period_end) : "the end of the paid period";
    const message = m.status === "active"
      ? `This stops automatic renewal. ${customerById(m.customer_id)?.name ?? "They"} keep member pricing until ${when}, and the card is not charged again.`
      : "This cancels the membership now. A failed renewal will not be retried.";
    if (!(await ask({ title: "Cancel this membership?", message, confirmLabel: "Cancel membership", danger: true }))) return;
    await finishCancel(m, false);
  }

  async function endNow(m: Membership) {
    const name = customerById(m.customer_id)?.name ?? "This customer";
    const when = m.current_period_end ? ` on ${fmtDate(m.current_period_end)}` : " at the end of the paid period";
    if (!(await ask({
      title: "End this membership now?",
      message: `${name} is set to cancel${when}. Ending it now stops member pricing today. The card will not be charged again.`,
      confirmLabel: "End now",
      danger: true,
    }))) return;
    try {
      if (live) await callMembership({ action: "end", membership_id: m.id });
      else await store.saveRow("memberships", { ...m, status: "canceled", cancel_at_period_end: false, canceled_at: new Date().toISOString() });
      await refresh();
      toast("Membership ended");
    } catch (e) { toast(errMsg(e, "Could not end the membership.")); }
  }

  function priceLine(p: MembershipPlan) {
    const summary = planIntroSummary(p, compactDollars);
    if (summary) return summary;
    const parts = [];
    if (p.monthly_price_cents != null) parts.push(`${money(p.monthly_price_cents)}/mo`);
    if (p.yearly_price_cents != null) parts.push(`${money(p.yearly_price_cents)}/yr`);
    return parts.join(" · ");
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">Memberships</h1>
          <p className="page-sub">Plans customers join with a card. The charge renews on your Stripe account until they cancel online.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit("new")}>{Icon.plus} New membership</button>
      </div>
      {live && !business.stripe_connected && (
        <div className="notice">Connect Stripe before customers can join or update a card. Membership charges go to your Stripe account, with no Quorra fee. <Link to="/integrations">Connect Stripe</Link></div>
      )}
      {!live && <div className="notice">Sample data. A live account charges the customer's card through the Stripe account you connect under Integrations.</div>}
      <div className="kpi-grid">
        <div className="kpi"><div className="lbl">Active members</div><div className="val">{active.length}</div></div>
        <div className="kpi"><div className="lbl">Yearly recurring</div><div className="val num">{money(recurring)}</div></div>
        <div className="kpi"><div className="lbl">Past due</div><div className="val">{memberships.filter((m) => m.status === "past_due").length}</div></div>
        <div className="kpi"><div className="lbl">Plans</div><div className="val">{membershipPlans.length}</div></div>
      </div>

      <div className="card flush">
        <div className="card-title" style={{ padding: "16px 16px 0" }}>Plans</div>
        {membershipPlans.length === 0 && <div className="empty">No memberships yet. Add one with a monthly price, a yearly price, or both.</div>}
        <div className="list">
          {membershipPlans.map((p) => {
            const rules = membershipRules.filter((r) => r.plan_id === p.id);
            const members = memberships.filter((m) => m.plan_id === p.id && m.status === "active").length;
            return (
              <div key={p.id} className="list-item" onClick={() => setEdit(p)} style={{ cursor: "pointer", alignItems: "flex-start" }}>
                <div className="grow">
                  <div className="title">{p.name} {!p.active && <span className="badge gray">Hidden</span>} {members > 0 && <span className="badge good">{members} member{members === 1 ? "" : "s"}</span>}</div>
                  <div className="small muted">{priceLine(p)}{p.include_visits ? ` · visit every ${p.visit_interval_months} mo` : ""}</div>
                  {rules.length > 0 && <div className="small muted">{rules.length} member pricing rule{rules.length === 1 ? "" : "s"}</div>}
                </div>
                <div className="right bold num">{(() => { const yearIntro = introDiscount(p, "year"); const monthIntro = introDiscount(p, "month"); if (yearIntro.active && yearIntro.introPriceCents != null) return money(yearIntro.introPriceCents); if (p.yearly_price_cents != null) return money(p.yearly_price_cents); if (monthIntro.active && monthIntro.introPriceCents != null) return money(monthIntro.introPriceCents); return p.monthly_price_cents != null ? money(p.monthly_price_cents) : ""; })()}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="row between wrap">
        <h2 className="page-title" style={{ fontSize: 20, margin: 0 }}>Members</h2>
        <button className="btn primary sm" onClick={() => setEnroll(customers[0]?.id ?? "")} disabled={!customers.length || !membershipPlans.some((p) => p.active)}>Enroll</button>
      </div>
      <SearchBox value={q} onChange={setQ} placeholder="Search by customer, email, phone or plan" />
      <div className="chips">
        {MEMBER_FILTERS.map(([k, label]) => (
          <button key={k} className={`chip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      <div className="card flush">
        {shown.length === 0 && <div className="empty">{memberships.length === 0 ? "No members yet" : "No members match this filter"}</div>}
        <div className="list">
          {shown.map((m) => {
            const plan = membershipPlans.find((p) => p.id === m.plan_id);
            const pays = paymentsFor(m.id, membershipPayments);
            const latest = pays[0];
            const fullyRefunded = Boolean(latest && latest.refunded_cents >= latest.amount_cents);
            const partialRefund = Boolean(latest && latest.refunded_cents > 0 && latest.refunded_cents < latest.amount_cents);
            const offerRefund = canRefund && m.status !== "incomplete" && (!latest || latest.refunded_cents < latest.amount_cents);
            const scheduled = m.status !== "canceled" && m.cancel_at_period_end;
            const offerEnd = canRefund && scheduled;
            const badge = membershipBadgeTone(m.status, m.cancel_at_period_end);
            return (
              <div key={m.id} className="list-item" style={{ alignItems: "flex-start" }}>
                <div className="grow">
                  <div className="title">{customerById(m.customer_id)?.name ?? "Customer"} <span className={`badge ${badge}`}>{statusLabel(m.status, m.cancel_at_period_end, m.current_period_end)}</span>{fullyRefunded && <span className="badge gray">Refunded</span>}{partialRefund && <span className="badge warn">Partial refund</span>}</div>
                  <div className="small muted">{plan?.name ?? "Membership"} · {money(billedPriceCents(m))} / {m.interval === "year" ? "year" : "month"}{m.current_period_end ? ` · ${scheduled || m.status === "canceled" ? "ends" : "renews"} ${fmtDate(m.current_period_end)}` : ""}</div>
                  {pays.length > 0 && (
                    <div className="small" style={{ marginTop: 6 }}>
                      {pays.slice(0, 3).map((p) => (
                        <div key={p.id} className="muted">{fmtDate(p.paid_at)} · {p.kind === "early_cancel" ? "Early-cancel fee · " : ""}{money(p.amount_cents)}{p.refunded_cents >= p.amount_cents ? " · Refunded" : p.refunded_cents > 0 ? ` · Refunded ${money(p.refunded_cents)}` : ""}</div>
                      ))}
                      {pays.length > 3 && <div className="muted">{pays.length - 3} earlier payment{pays.length - 3 === 1 ? "" : "s"}</div>}
                    </div>
                  )}
                  <div className="row wrap" style={{ marginTop: 8 }}>
                    <button className="btn sm" type="button" onClick={() => setCardsFor(m)}>Report Cards</button>
                    {m.status !== "canceled" && !scheduled && <button className="btn sm" type="button" onClick={() => void cancel(m)}>Cancel</button>}
                    {offerEnd && <button className="btn sm danger" type="button" onClick={() => void endNow(m)}>End now</button>}
                    {offerRefund && <button className="btn sm" type="button" onClick={() => setRefundFor(m)}>Refund</button>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="card stack">
        <div className="bold">Manage my plan</div>
        <p className="small muted" style={{ margin: 0 }}>Put this on your website. A customer enters the email or mobile number on their account, and we send their private link so they can view the plan, update the card, or cancel. A name or street address will not open a plan.</p>
        {live && !business.portal_slug && <p className="small muted" style={{ margin: 0 }}>This is the long link. Set a shorter one in <Link to="/settings">Settings</Link>. The long link keeps working after you do.</p>}
        <input className="input" readOnly value={manage || "Available on live accounts"} onFocus={(e) => e.currentTarget.select()} aria-label="Manage my plan link" />
        {manage && (
          <div className="row wrap">
            <button className="btn" type="button" onClick={async () => { try { await navigator.clipboard.writeText(manage); toast("Link copied"); } catch { toast("Copy failed"); } }}>Copy link</button>
            <a className="btn" href={manage} target="_blank" rel="noopener">Open page</a>
          </div>
        )}
      </div>
      <div className="small muted">Customers can also update a card or cancel from their portal link. Canceling online stops the next charge at the end of the paid period. A membership that is set to cancel stays on Open and Active until that date, with a Cancels badge. California automatic-renewal rules are why the signup terms and the cancel button are both on that page. Only the account owner can refund a charge or end one of those early.</div>
      {edit && <PlanForm plan={edit === "new" ? undefined : edit} rules={membershipRules} onClose={() => setEdit(null)} />}
      {enroll != null && <EnrollForm customerId={enroll} onClose={() => setEnroll(null)} />}
      {refundFor && <RefundForm membership={refundFor} payments={paymentsFor(refundFor.id, membershipPayments)} onClose={() => setRefundFor(null)} />}
      {feeFor && (
        <Sheet title="Cancel this membership?" onClose={() => setFeeFor(null)}>
          <div className="stack">
            <p className="small">Cancel stays free. Check the box only if you also want to charge the early-cancel fee they agreed to.</p>
            <label className="check-row">
              <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} />
              Charge the early-cancel fee ({money(earlyCancelQuote({ mode: feeFor.early_cancel_mode, flatCents: feeFor.early_cancel_flat_cents, monthlyPriceCents: feeFor.price_cents, minimumTermEndsAt: feeFor.minimum_term_ends_at, introPriceCents: feeFor.intro_price_cents, introEndsAt: feeFor.intro_ends_at }).cents)})
            </label>
            <div className="small muted">The fee is charged to the card on file on your Stripe account. The membership is canceled only after that charge succeeds. End now stays free.</div>
            <button className="btn danger block" type="button" onClick={() => void finishCancel(feeFor, chargeFee)}>{chargeFee ? "Charge fee and cancel" : "Cancel with no fee"}</button>
          </div>
        </Sheet>
      )}
      {cardsFor && (
        <Sheet title="Report Cards" onClose={() => setCardsFor(null)}>
          <div className="stack">
            <div>
              <div className="bold">{customerById(cardsFor.customer_id)?.name ?? "Customer"}</div>
              <div className="small muted">{membershipPlans.find((p) => p.id === cardsFor.plan_id)?.name ?? "Membership"}</div>
            </div>
            <ReportList
              reports={jobReports.filter((r) => r.customer_id === cardsFor.customer_id)}
              customer={customerById(cardsFor.customer_id)}
              title="Report Cards"
              empty="No Report Cards yet."
            />
          </div>
        </Sheet>
      )}
    </div>
  );
}
