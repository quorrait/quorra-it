import SearchBox, { searchHit } from "../components/SearchBox";
import { FlagBanner } from "../components/FlagBanner";
import { useState, type ReactNode } from "react";
import KebabMenu, { type KebabItem } from "../components/KebabMenu";
import { Link, useNavigate } from "react-router-dom";
import { useData } from "../lib/app";
import { supabase, hasSupabase } from "../lib/supabase";
import { moneyShort } from "../lib/money";
import MemberMark from "../components/MemberMark";
import { memberBadgeText, membersFirst, priorityWorkOrders } from "../lib/memberPriority";
import { fmtDate, fmtTime } from "../lib/dates";
import { Field, Icon, JobBadge, Sheet, Spinner, useToast, useConfirm } from "../components/ui";
import { centsToStr, strToCents } from "../components/LineItems";
import EstimateForm from "../components/EstimateForm";
import HouseView from "../components/HouseView";
import JobForm from "../components/JobForm";
import type { Lead, LeadStage } from "../lib/types";
import { stageAfterBuildQuote } from "../lib/leadStage";
import { needsChoice } from "../lib/tiers";
import { ClaimControls, NeedsReviewPill } from "../components/BookingReviewPanel";
import { isPendingBooking } from "../lib/bookingOps";

export const STAGE_LABEL: Record<LeadStage, string> = {
  new: "New", contacted: "Contacted", send_quote: "Send quote", quote_sent: "Quote sent", work_order: "Work order", declined: "Declined", completed: "Completed",
};
const PIPELINE: LeadStage[] = ["new", "contacted", "send_quote", "quote_sent"];
const SOURCES = ["Website form", "Google", "Referral", "Yelp", "Facebook", "Nextdoor", "Repeat customer", "Other"];
const REASONS = ["Price too high", "Went with someone else", "Not ready yet", "No response", "Out of service area", "Other"];

type Tab = "pipeline" | "work" | "declined" | "completed";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function LeadForm({ lead, onClose, onBuildQuote }: { lead?: Lead; onClose(): void; onBuildQuote?(l: Lead): void }) {
  const { store, refresh } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [f, setF] = useState({
    name: lead?.name ?? "", phone: lead?.phone ?? "", email: lead?.email ?? "", address: lead?.address ?? "",
    source: lead?.source ?? "Google", service: lead?.service ?? "", value: centsToStr(lead?.value_cents ?? 0), notes: lead?.notes ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  async function save() {
    if (!f.name.trim()) { toast("Add a name"); return null; }
    const saved = await store.saveRow("leads", {
      id: lead?.id, name: f.name.trim(), phone: f.phone, email: f.email, address: f.address, source: f.source, service: f.service,
      value_cents: strToCents(f.value), stage: lead?.stage ?? "new", notes: f.notes, customer_id: lead?.customer_id ?? null,
      estimate_id: lead?.estimate_id ?? null, job_id: lead?.job_id ?? null, created_at: lead?.created_at ?? new Date().toISOString(),
    });
    await refresh();
    return saved;
  }

  const { customers } = useData();
  const norm = (s: string) => s.replace(/\D/g, "").slice(-10);
  const hit = customers.find((c) => c.flag && ((f.phone && norm(f.phone).length >= 7 && norm(c.phone) === norm(f.phone)) || (f.email && c.email.toLowerCase() === f.email.toLowerCase())));
  return (
    <Sheet title={lead ? lead.name : "New lead"} onClose={onClose}>
      <div className="stack">
        <FlagBanner c={hit} />
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} /></Field>
        <div className="grid2 stack-sm">
          <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={set("phone")} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
        </div>
        <Field label="Address"><input className="input" value={f.address} onChange={set("address")} /></Field>
        <HouseView address={f.address} />
        <Field label="Service requested"><input className="input" value={f.service} onChange={set("service")} placeholder="e.g. AC replacement, panel upgrade" /></Field>
        <div className="grid2 stack-sm">
          <Field label="Est. value ($)"><input className="input" inputMode="decimal" value={f.value} onChange={set("value")} /></Field>
          <Field label="Source"><select className="select" value={f.source} onChange={set("source")}>{SOURCES.map((s) => <option key={s}>{s}</option>)}</select></Field>
        </div>
        <Field label="Notes"><textarea className="textarea" value={f.notes} onChange={set("notes")} /></Field>
        <button className="btn primary block" onClick={async () => { if (await save()) { toast("Lead saved"); onClose(); } }}>Save lead</button>
        {lead && !lead.estimate_id && lead.stage !== "work_order" && onBuildQuote && (
          <button className="btn block" onClick={async () => { const s = await save(); if (s) { onClose(); onBuildQuote(s); } }}>Build quote</button>
        )}
        {lead && <button className="btn danger block" onClick={async () => { if (await ask({ title: "Delete this lead?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true })) { if (lead.job_id) await store.deleteJob(lead.job_id).catch(() => undefined); await store.deleteRow("leads", lead.id); await refresh(); onClose(); } }}>Delete</button>}
      </div>
    </Sheet>
  );
}

export default function Leads() {
  const { loading, leads, jobs, estimates, customers, store, refresh, memberships, membershipPlans } = useData();
  const toast = useToast();
  const askDel = useConfirm();
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>("pipeline");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<Lead | "new" | null>(null);
  const [picked, setPicked] = useState<LeadStage | null>(null);
  const [quote, setQuote] = useState<{ lead: Lead; customerId: string; fromButton: boolean } | null>(null);
  const [schedule, setSchedule] = useState<{ lead: Lead; customerId: string } | null>(null);
  const [decline, setDecline] = useState<Lead | null>(null);

  if (loading) return <Spinner />;

  const patch = async (l: Lead, p: Partial<Lead>) => { await store.saveRow("leads", { ...l, ...p }); await refresh(); };

  /** A lead becomes a customer the first time we build a quote or a job for them. */
  async function customerFor(l: Lead): Promise<string> {
    if (l.customer_id && customers.some((c) => c.id === l.customer_id)) return l.customer_id;
    let c = customers.find((x) => norm(x.name) === norm(l.name));
    if (!c) c = await store.saveCustomer({ name: l.name, phone: l.phone, email: l.email, address: l.address, notes: "" });
    await store.saveRow("leads", { ...l, customer_id: c.id });
    await refresh(); // so the new customer is available in the forms that open next
    return c.id;
  }

  async function nudge(estId: string) {
    const { data, error } = await supabase!.functions.invoke("send-nudge", { body: { estimate_id: estId } });
    if (error) { let m = ""; try { m = (await (error as { context?: Response }).context?.json())?.error ?? ""; } catch { /* ignore */ } return toast(m || "Could not send. Deploy the send-nudge function."); }
    const r = (data?.email ?? {}) as { sent?: boolean; reason?: string };
    if (r.sent) { await refresh(); toast("Reminder sent to pick a time"); } else toast(r.reason || "Could not send");
  }

  async function startQuote(l: Lead, fromButton: boolean) {
    setQuote({ lead: l, customerId: await customerFor(l), fromButton });
  }

  async function move(l: Lead, stage: LeadStage) {
    if (l.stage === stage) return;
    if (stage === "send_quote" && !(l.estimate_id && estimates.some((e) => e.id === l.estimate_id))) {
      return startQuote(l, false);
    }
    if (stage === "quote_sent") {
      const est = estimates.find((e) => e.id === l.estimate_id);
      if (est && needsChoice(est)) {
        toast("Choose Good, Better, or Best on the estimate before sending it.");
        nav(`/estimates/${est.id}`);
        return;
      }
      if (est && est.status === "draft") await store.saveRow("estimates", { ...est, status: "sent" });
      return patch(l, { stage });
    }
    if (stage === "work_order" && l.job_id && jobs.some((j) => j.id === l.job_id)) return patch(l, { stage });
    if (stage === "work_order") return setSchedule({ lead: l, customerId: await customerFor(l) });
    if (stage === "declined") return setDecline(l);
    return patch(l, { stage });
  }

  const hit = (l: Lead) => searchHit(q, [l.name, l.phone, l.email, l.address, l.service, l.notes, l.source], l.value_cents);
  const isMember = (l: Lead) => Boolean(memberBadgeText(l.customer_id, memberships, membershipPlans));
  const pipeline = leads.filter((l) => PIPELINE.includes(l.stage) && hit(l));
  const jobDone = (l: Lead) => Boolean(l.job_id && jobs.find((j) => j.id === l.job_id)?.status === "completed");
  const work = leads.filter((l) => l.stage === "work_order" && !jobDone(l) && hit(l));
  const completed = leads.filter((l) => (l.stage === "completed" || (l.stage === "work_order" && jobDone(l))) && hit(l));
  const del = async (l: Lead) => { if (await askDel({ title: "Delete this work order?", message: "This removes it from Leads and deletes its job from your calendar.", confirmLabel: "Delete", danger: true })) { if (l.job_id) await store.deleteJob(l.job_id).catch(() => undefined); await store.deleteRow("leads", l.id); await refresh(); toast("Deleted"); } };
  const declined = leads.filter((l) => l.stage === "declined" && hit(l));
  const sum = (a: Lead[]) => a.reduce((s, l) => s + l.value_cents, 0);
  const won = work.length + completed.length;
  // Open on the first stage that has leads, unless one was picked.
  const stage: LeadStage = picked ?? PIPELINE.find((st) => pipeline.some((l) => l.stage === st)) ?? "new";
  const stageRows = membersFirst(pipeline.filter((l) => l.stage === stage), isMember);
  const rate = won + declined.length ? Math.round((won / (won + declined.length)) * 100) : null;

  /** Each lead gets one main button. Everything else lives in its three-dot menu. */
  const actions = (l: Lead): { main: ReactNode; items: KebabItem[] } => {
    const est = estimates.find((e) => e.id === l.estimate_id);
    const btn = (label: string, fn: () => void) => (
      <button className="btn sm primary" style={{ minHeight: 44, padding: "0 18px" }} onClick={(e) => { e.stopPropagation(); fn(); }}>{label}</button>
    );
    const items: KebabItem[] = [];
    let main: ReactNode = null;
    switch (l.stage) {
      case "new": main = btn("Mark contacted", () => void move(l, "contacted")); break;
      case "contacted": main = btn("Send quote →", () => void move(l, "send_quote")); break;
      case "send_quote": main = est ? btn("Open quote", () => nav(`/estimates/${est.id}`)) : btn("Build quote", () => void move(l, "send_quote")); break;
      case "quote_sent":
        main = est?.status === "approved"
          ? btn("Schedule", () => void move(l, "work_order"))
          : btn("Mark accepted", async () => { if (est) await store.saveRow("estimates", { ...est, status: "approved" }); await refresh(); void move(l, "work_order"); });
        if (est) items.push({ label: "View quote", onClick: () => nav(`/estimates/${est.id}`) });
        if (est?.status === "approved" && !est.job_id && hasSupabase) items.push({ label: est.schedule_nudges ? `Nudge again (${est.schedule_nudges} sent)` : "Nudge to schedule", onClick: () => void nudge(est.id) });
        break;
      default: return { main: null, items };
    }
    items.push({ label: "", heading: "Move to", onClick: () => {} });
    for (const st of PIPELINE) if (st !== l.stage) items.push({ label: STAGE_LABEL[st], onClick: () => void move(l, st) });
    items.push({ label: "Decline", danger: true, onClick: () => void move(l, "declined") });
    return { main, items };
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1 className="page-title">Leads</h1><p className="page-sub">New requests, quotes out, and accepted work.</p></div>
        <button className="btn primary" onClick={() => setEdit("new")}>{Icon.plus} New lead</button>
      </div>

      <p className="caption-line">
        <b>{pipeline.length} open</b> · {moneyShort(sum(pipeline))} · {leads.filter((l) => l.stage === "new").length} need a follow-up{rate === null ? "" : ` · ${rate}% close rate`}
      </p>

      <div className="toolbar-row">
        <div className="toolbar-search"><SearchBox value={q} onChange={setQ} placeholder="Search leads" /></div>
        <div className="chips wrap">
          <button className={`chip${tab === "pipeline" ? " on" : ""}`} onClick={() => setTab("pipeline")}>Open ({pipeline.length})</button>
          <button className={`chip${tab === "work" ? " on" : ""}`} onClick={() => setTab("work")}>Work orders ({work.length})</button>
          <button className={`chip${tab === "completed" ? " on" : ""}`} onClick={() => setTab("completed")}>Completed ({completed.length})</button>
          <button className={`chip${tab === "declined" ? " on" : ""}`} onClick={() => setTab("declined")}>Declined ({declined.length})</button>
        </div>
      </div>

      {tab === "pipeline" && (
        <>
          <div className="chips wrap">
            {PIPELINE.map((st) => {
              const n = pipeline.filter((l) => l.stage === st).length;
              return <button key={st} className={`chip${stage === st ? " on" : ""}`} onClick={() => setPicked(st)}>{STAGE_LABEL[st]} ({n})</button>;
            })}
          </div>
          <div className="card flush">
            {stageRows.length === 0 && <div className="empty">No leads in {STAGE_LABEL[stage]}</div>}
            <div className="list">
              {stageRows.map((l) => {
                const act = actions(l);
                const est = estimates.find((e) => e.id === l.estimate_id);
                return (
                  <div key={l.id} className={`list-item lead-row${isMember(l) ? " member-job" : ""}`} onClick={() => setEdit(l)}>
                    <div className="grow">
                      <div className="card-badges"><span className="bold">{l.name}</span><MemberMark customerId={l.customer_id} />{l.source === "Website form" && <span className="badge blue">Web</span>}{isMember(l) && (l.stage === "quote_sent" || Boolean(est?.schedule_note)) && <span className="badge good">Member request</span>}</div>
                      <div className="small muted">{l.service || "No details"} · {fmtDate(l.created_at)}{l.value_cents ? ` · ${moneyShort(l.value_cents)}` : ""}</div>
                      {(l.source === "Website form" || l.claimed_by) && (
                        <div className="row wrap" style={{ gap: 8, marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
                          <ClaimControls lead={l} compact />
                        </div>
                      )}
                      {l.stage === "quote_sent" && est?.status === "approved" && !est.job_id && <div className="small" style={{ color: "#067647", marginTop: 4 }}>Accepted, waiting for them to pick a time</div>}
                    </div>
                    <div className="lead-actions">{act.main}<KebabMenu items={act.items} label={`More actions for ${l.name}`} /></div>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}

      {tab === "work" && (
        <div className="card flush">
          {work.length === 0 && <div className="empty">Accepted quotes appear here once they are scheduled.</div>}
          <div className="list">
            {priorityWorkOrders(work, isMember, (l) => Boolean(l.job_id && jobs.some((j) => j.id === l.job_id))).map((l) => {
              const job = jobs.find((j) => j.id === l.job_id);
              return (
                <div key={l.id} className={`list-item${isMember(l) ? " member-job" : ""}`} onClick={async () => (job ? nav(`/jobs/${job.id}`) : setSchedule({ lead: l, customerId: await customerFor(l) }))}>
                  <div className="grow">
                    <div className="title">{l.name} <MemberMark customerId={l.customer_id} />{!job && isMember(l) && <span className="badge good">Member request</span>}</div>
                    <div className="small muted">{l.service}{job?.start_at ? ` · ${fmtDate(job.start_at)} ${fmtTime(job.start_at)}` : " · not scheduled yet"}</div>
                    {(job && (isPendingBooking(job) || job.claimed_by || l.claimed_by)) || (!job && (l.claimed_by || l.source === "Online booking")) ? (
                      <div className="row wrap" style={{ gap: 8, marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
                        <ClaimControls job={job} lead={l} compact />
                      </div>
                    ) : null}
                  </div>
                  <div className="right">{l.value_cents > 0 && <div className="bold num">{moneyShort(l.value_cents)}</div>}{job ? (isPendingBooking(job) ? <NeedsReviewPill job={job} /> : <JobBadge status={job.status} />) : <span className="badge gray">Tap to schedule</span>}<button className="btn sm danger" style={{ marginLeft: 14 }} onClick={(e) => { e.stopPropagation(); void del(l); }}>Delete</button></div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "completed" && (
        <div className="card flush">
          {completed.length === 0 && <div className="empty">Paid jobs move here from Work orders.</div>}
          <div className="list">
            {completed.map((l) => {
              const job = jobs.find((j) => j.id === l.job_id);
              return (
                <div key={l.id} className="list-item" onClick={() => (job ? nav(`/jobs/${job.id}`) : setEdit(l))}>
                  <div className="grow"><div className="title">{l.name}</div><div className="small muted">{l.service}{job?.start_at ? ` · ${fmtDate(job.start_at)}` : ""}</div></div>
                  <div className="right">{l.value_cents > 0 && <div className="bold num">{moneyShort(l.value_cents)}</div>}<span className="badge good">Paid</span><button className="btn sm danger" style={{ marginLeft: 14 }} onClick={(e) => { e.stopPropagation(); void del(l); }}>Delete</button></div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "declined" && (
        <div className="card flush">
          {declined.length === 0 && <div className="empty">No declined leads.</div>}
          <div className="list">
            {declined.map((l) => (
              <div key={l.id} className="list-item" onClick={() => setEdit(l)}>
                <div className="grow"><div className="title">{l.name}</div><div className="small muted">{l.service || "No details"}{l.notes ? ` · ${l.notes.split("\n").pop()}` : ""}</div></div>
                <div className="right"><div className="bold num">{l.value_cents ? moneyShort(l.value_cents) : ""}</div>
                  <button className="btn sm" onClick={(e) => { e.stopPropagation(); void patch(l, { stage: "contacted" }); toast("Moved back to Contacted"); }}>Reopen</button></div>
              </div>
            ))}
          </div>
        </div>
      )}

      {edit && <LeadForm lead={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} onBuildQuote={(l) => void startQuote(l, true)} />}

      {quote && (
        <EstimateForm customerId={quote.customerId} title={quote.lead.service} leadAddress={quote.lead.address} onClose={() => setQuote(null)}
          onSaved={async (est) => { await patch(quote.lead, { estimate_id: est.id, stage: quote.fromButton ? stageAfterBuildQuote(quote.lead.stage) : "send_quote", customer_id: quote.customerId }); toast("Quote built. Send it, then confirm it was sent."); nav(`/estimates/${est.id}`); }} />
      )}

      {schedule && (
        <JobForm fromLead defaultCustomer={schedule.customerId} defaultTitle={schedule.lead.service || schedule.lead.name} onClose={() => setSchedule(null)}
          onSaved={async (job) => {
            const est = estimates.find((e) => e.id === schedule.lead.estimate_id);
            if (est) await store.saveRow("estimates", { ...est, status: "approved", job_id: job.id });
            await patch(schedule.lead, { stage: "work_order", job_id: job.id });
            toast("On the calendar and in Work orders");
            setTab("work");
          }} />
      )}

      {decline && (
        <Sheet title={`Why did ${decline.name} decline?`} onClose={() => setDecline(null)}>
          <div className="stack">
            {REASONS.map((r) => (
              <button key={r} className="btn block" onClick={async () => {
                const est = estimates.find((e) => e.id === decline.estimate_id);
                if (est && est.status !== "declined") await store.saveRow("estimates", { ...est, status: "declined" });
                await patch(decline, { stage: "declined", notes: `${decline.notes ? decline.notes + "\n" : ""}Declined: ${r}` });
                setDecline(null); setTab("declined");
              }}>{r}</button>
            ))}
          </div>
        </Sheet>
      )}
      <Link to="/settings" className="small muted no-print" style={{ alignSelf: "center" }}>Add a lead form to your website under Settings</Link>
    </div>
  );
}
