import { useState } from "react";
import HouseView from "../components/HouseView";
import { streetViewUrl } from "../../supabase/functions/_shared/houseView";
import { supabase } from "../lib/supabase";
import { errMsg } from "../lib/errors";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useData } from "../lib/app";
import { fmtDate, fmtDuration, fmtTime, fmtVariance, quotedMinutes } from "../lib/dates";
import { Field, Icon, InvoiceBadge, JobBadge, Sheet, Spinner, useToast, useConfirm } from "../components/ui";
import JobForm from "../components/JobForm";
import CustomerForm from "../components/CustomerForm";
import InvoiceForm from "../components/InvoiceForm";
import EstimateForm from "../components/EstimateForm";
import { invoiceTotals, isOverdue, lineTotal, money } from "../lib/money";
import { buildIcs, downloadIcs } from "../lib/ics";
import { jobEvents } from "../lib/jobEvents";
import { amountPaid } from "../lib/money";
import type { JobStatus } from "../lib/types";
import { reviewBody, reviewRequest } from "../lib/review";
import { closeoutBlockMessage, closeoutQuestions, closeoutRequired, jobBuildsReport } from "../lib/checklist";
import { activeMember } from "../lib/membership";
import ChecklistGate, { useChecklistBlock } from "../components/ChecklistGate";
import MemberMark from "../components/MemberMark";
import ReportList from "../components/ReportList";
import { smsHref, TextRouteSheet } from "../components/CustomerText";
import { quoTextingOn } from "../lib/integrationCard";
import BookingReviewPanel from "../components/BookingReviewPanel";

export default function JobDetail() {
  const { id } = useParams();
  const { loading, me, business, store, jobs, leads, invoices, estimates, payments, customerById, purchaseOrders, timeEntries, team, refresh, can, allows, jobTypes, checklistReady, checklistTemplates, checklistTemplateItems, jobChecklists, jobReports, memberships } = useData();
  const nav = useNavigate();
  const toast = useToast();
  const ask = useConfirm();
  const [editing, setEditing] = useState(false);
  const [editCustomer, setEditCustomer] = useState(false);
  const [privateNotes, setPrivateNotes] = useState<string | null>(null);
  const [privateBusy, setPrivateBusy] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [invoicing, setInvoicing] = useState(false);
  const [timing, setTiming] = useState(false);
  const [resched, setResched] = useState<{ start: string; end: string; tell: boolean } | null>(null);
  const [reBusy, setReBusy] = useState(false);
  const [hrs, setHrs] = useState("");
  const [mins, setMins] = useState("");
  const [cardLeft, setCardLeft] = useState<boolean | null>(null);
  const [planOffered, setPlanOffered] = useState<boolean | null>(null);
  const [textAsk, setTextAsk] = useState<{ phone: string; body: string; title: string } | null>(null);
  const [streetHref, setStreetHref] = useState("");
  const job = jobs.find((j) => j.id === id);
  const block = useChecklistBlock(job?.id);

  if (loading) return <Spinner />;
  if (!job) return <div className="empty">Job not found. <Link to="/jobs" style={{ color: "var(--brand)" }}>Back to jobs</Link></div>;

  const customer = customerById(job.customer_id);
  const quoOn = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  const jobInvoices = invoices.filter((i) => i.job_id === job.id && i.status !== "void");
  const jobEstimate = estimates.filter((e) => e.job_id === job.id).sort((a, b) => b.number - a.number)[0];
  const maps = `https://maps.google.com/?q=${encodeURIComponent(job.address)}`;
  const typeName = jobTypes.find((t) => t.id === job.job_type_id)?.name;
  const jobChecklist = jobChecklists.find((c) => c.job_id === job.id) ?? null;
  const checklistTemplate = job.job_type_id ? checklistTemplates.find((t) => t.job_type_id === job.job_type_id) ?? null : null;
  const jobReportCards = jobReports.filter((r) => r.job_id === job.id || (jobChecklist && r.checklist_id === jobChecklist.id));
  const closeoutAsk = checklistReady ? closeoutQuestions({
    business,
    buildsReport: jobBuildsReport({
      checklist: jobChecklist,
      templateItemCount: checklistTemplate ? checklistTemplateItems.filter((item) => item.template_id === checklistTemplate.id).length : 0,
      hasReport: jobReportCards.length > 0,
    }),
    activeMember: Boolean(activeMember(job.customer_id, memberships)),
  }) : { reportCard: false, carePlan: false };
  const askCloseout = closeoutAsk.reportCard || closeoutAsk.carePlan;

  const quoted = quotedMinutes(job);
  function openTiming() {
    // Suggest the time since Start job (rounded to 15 minutes), or the quoted time if it was never started.
    const since = job!.actual_minutes ?? (job!.started_at ? Math.max(15, Math.round((Date.now() - new Date(job!.started_at).getTime()) / 900000) * 15) : quoted);
    setHrs(String(Math.floor(since / 60))); setMins(String(since % 60));
    setTiming(true);
  }
  async function saveTime(complete: boolean, answers?: { card: boolean | null; offered: boolean | null }) {
    const total = (parseInt(hrs || "0", 10) || 0) * 60 + (parseInt(mins || "0", 10) || 0);
    if (total <= 0) return toast("Enter the time it took");
    const card = answers ? answers.card : cardLeft;
    const offered = answers ? answers.offered : planOffered;
    if (complete && block) return toast(block);
    const closeoutAnswers = {
      report_card_left: closeoutAsk.reportCard ? card : job!.report_card_left,
      care_plan_offered: closeoutAsk.carePlan ? offered : job!.care_plan_offered,
    };
    const closeout = complete ? closeoutBlockMessage(business, closeoutAnswers, closeoutAsk) : null;
    if (closeout) return toast(closeout);
    try {
      await store.saveJob({
        ...job!,
        status: complete ? "completed" : job!.status,
        actual_minutes: total,
        ...(complete && closeoutAsk.reportCard ? { report_card_left: card } : {}),
        ...(complete && closeoutAsk.carePlan ? { care_plan_offered: offered } : {}),
      });
      await refresh();
      setTiming(false);
      toast(complete ? "Job completed" : "Time updated");
    } catch (e) {
      toast(errMsg(e, "Could not save"));
    }
  }

  function where(): Promise<{ lat: number; lng: number } | null> {
    return new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 });
    });
  }
  async function checkIn(kind: "en_route" | "arrived") {
    const pos = await where();
    const now = new Date().toISOString();
    const patch = kind === "en_route"
      ? { en_route_at: now, en_route_lat: pos?.lat ?? null, en_route_lng: pos?.lng ?? null }
      : { arrived_at: now, arrived_lat: pos?.lat ?? null, arrived_lng: pos?.lng ?? null };
    await store.saveJob({ ...job!, ...patch });
    await refresh();
    toast(pos ? (kind === "en_route" ? "On my way recorded with your location" : "Arrival recorded with your location") : (kind === "en_route" ? "On my way recorded (location not shared)" : "Arrival recorded (location not shared)"));
    if (kind === "en_route" && customer?.phone) {
      const who = me.name.split(" ")[0];
      const msg = `Hi ${customer.name.split(" ")[0]}, this is ${who} with ${business.name || "us"}. I'm on my way to ${job!.address || "your location"} now.`;
      if (quoOn) setTextAsk({ phone: customer.phone, body: msg, title: "Text the customer?" });
      else if (await ask({ title: "Text the customer?", message: "Let them know you're on your way.", confirmLabel: "Send text", cancelLabel: "Not now" })) location.href = smsHref(customer.phone, msg);
    }
  }

  async function setStatus(status: JobStatus) {
    await store.saveJob({ ...job!, status, ...(status === "in_progress" ? { started_at: new Date().toISOString() } : {}) });
    await refresh();
    toast(status === "completed" ? "Job completed" : status === "in_progress" ? "Job started" : "Status updated");
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <Link to="/jobs" className="small muted bold">← Jobs</Link>
          <h1 className="page-title" style={{ fontSize: 24 }}>{job.title}</h1>
          <p className="page-sub">{typeName ? `${typeName} · ` : "No job type · "}{job.unscheduled || !job.start_at ? "Not scheduled yet" : `${fmtDate(job.start_at)} · ${fmtTime(job.start_at)} – ${fmtTime(job.end_at ?? job.start_at)}`}</p>
          <p className="page-sub" style={{ marginTop: 4 }}>Assigned to <b>{job.assigned_to || "Unassigned"}</b></p>
          <MemberMark customerId={job.customer_id} />
        </div>
        <JobBadge status={job.status} />
      </div>

      <BookingReviewPanel job={job} lead={leads.find((l) => l.job_id === job.id)} />

      {(job.status === "scheduled" || job.status === "in_progress") && (
        <div className="card stack">
          <div className="card-title" style={{ margin: 0 }}>Arrival</div>
          <div className="grid2">
            <button className="btn" disabled={Boolean(job.en_route_at)} onClick={() => void checkIn("en_route")}>On my way</button>
            <button className="btn" disabled={Boolean(job.arrived_at)} onClick={() => void checkIn("arrived")}>I've arrived</button>
          </div>
          {(job.en_route_at || job.arrived_at) && (
            <div className="small muted">
              {job.en_route_at && <div>On the way since {fmtTime(job.en_route_at)}{job.en_route_lat != null && <> · <a href={`https://maps.google.com/?q=${job.en_route_lat},${job.en_route_lng}`} target="_blank" rel="noopener" style={{ color: "var(--brand)" }}>see location</a></>}</div>}
              {job.arrived_at && <div>Arrived {fmtTime(job.arrived_at)}{job.arrived_lat != null && <> · <a href={`https://maps.google.com/?q=${job.arrived_lat},${job.arrived_lng}`} target="_blank" rel="noopener" style={{ color: "var(--brand)" }}>see location</a></>}</div>}
            </div>
          )}
        </div>
      )}

      {job.status === "scheduled" && (
        <button className="btn dark block" style={{ minHeight: 54 }} onClick={() => setStatus("in_progress")}>Start job</button>
      )}
      {job.status === "in_progress" && !block && (
        <button className="btn good block" style={{ minHeight: 54 }} onClick={openTiming}>{Icon.check} Mark complete</button>
      )}
      {block && <ChecklistGate jobId={job.id} />}
      {checklistReady && (job.job_type_id || jobChecklist) && (
        <Link className="btn dark block" style={{ minHeight: 54 }} to={`/jobs/${job.id}/checklist`}>Visit checklist</Link>
      )}
      {(jobReportCards.length > 0 || jobChecklist?.status === "submitted") && (
        <button className="btn dark block" style={{ minHeight: 54 }} type="button" onClick={() => document.getElementById("report-card")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Report Card</button>
      )}
      {jobReportCards.length > 0 && jobChecklist?.status === "open" && <div className="small muted">The checklist was reopened. This is the last Report Card until it is submitted again.</div>}
      <ReportList
        reports={jobReportCards}
        customer={customer}
        title="Report Card"
        empty={jobChecklist?.status === "submitted" ? "The checklist is submitted. The Report Card is not saved yet." : undefined}
      />

      {(job.status === "completed" || job.status === "in_progress") && (
        <div className="card stack">
          <div className="row between">
            <div className="card-title" style={{ margin: 0 }}>Time on the job</div>
            {job.status === "completed" && <button className="btn sm" onClick={openTiming}>Edit time</button>}
          </div>
          <div className="grid2">
            <div className="kpi"><div className="lbl">Quoted</div><div className="val">{fmtDuration(quoted)}</div></div>
            <div className="kpi"><div className="lbl">Took</div><div className="val">{job.actual_minutes != null ? fmtDuration(job.actual_minutes) : "Not recorded"}</div></div>
          </div>
          {job.actual_minutes != null && <div className="small muted">{fmtVariance(job.actual_minutes, quoted)}</div>}
          {job.status === "completed" && customerById(job.customer_id) && (
            <div className="job-actions">
              <button className="btn" onClick={() => { const c = customerById(job.customer_id)!; const body = reviewBody(business, c); if (!body) return toast("Add your Google review link in Settings first"); if (quoOn) setTextAsk({ phone: c.phone, body, title: "Ask for a review?" }); else location.href = reviewRequest(business, c, "text") ?? ""; }}>Ask for a review (text)</button>
              <button className="btn" onClick={() => { const c = customerById(job.customer_id)!; const href = reviewRequest(business, c, "email"); if (!href) return toast("Add your Google review link in Settings first"); location.href = href; }}>Ask for a review (email)</button>
            </div>
          )}
        </div>
      )}

      {can("money") && (() => {
        const billed = jobInvoices.reduce((a, i) => a + invoiceTotals(i).total, 0);
        const paid = jobInvoices.reduce((a, i) => a + amountPaid(i.id, payments), 0);
        const mats = allows("purchase_orders") ? purchaseOrders.filter((p) => p.job_id === job.id && p.status !== "canceled").reduce((a, p) => a + p.items.reduce((b, li) => b + lineTotal(li), 0), 0) : 0;
        const labor = allows("reports") ? timeEntries.filter((t) => t.job_id === job.id && t.end_at).reduce((a, t) => a + Math.round(((new Date(t.end_at!).getTime() - new Date(t.start_at).getTime()) / 3600_000) * (team.find((m) => m.id === t.member_id)?.hourly_cents ?? 0)), 0) : 0;
        const profit = billed - mats - labor;
        return (
          <div className="card">
            <div className="card-title">Job profit</div>
            <div className="row between"><span className="muted">Billed</span><b className="num">{money(billed)}</b></div>
            <div className="row between"><span className="muted">Paid so far</span><b className="num">{money(paid)}</b></div>
            {allows("purchase_orders") && <div className="row between"><span className="muted">Materials (POs)</span><b className="num">-{money(mats)}</b></div>}
            {allows("reports") && <div className="row between"><span className="muted">Labor (timesheets)</span><b className="num">-{money(labor)}</b></div>}
            {allows("reports") && <div className="row between" style={{ borderTop: "1px solid var(--line)", marginTop: 8, paddingTop: 8 }}><b>Profit</b>{billed > 0 ? <b className="num" style={{ color: profit >= 0 ? "var(--good)" : "var(--bad)" }}>{money(profit)} ({Math.round((profit / billed) * 100)}%)</b> : <span className="small muted">Not billed yet</span>}</div>}
          </div>
        );
      })()}

      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Customer</div>
        <div>
          {customer ? (
            <button type="button" className="bold" style={{ fontSize: 18, background: "none", border: 0, padding: 0, color: "var(--brand)", cursor: "pointer", textAlign: "left" }} onClick={() => setEditCustomer(true)}>
              {customer.name}
            </button>
          ) : <div className="bold" style={{ fontSize: 18 }}>Customer</div>}
          <div className="small muted copy">{job.address}</div>
          {customer && <div className="small muted">Tap the name to edit this customer</div>}
        </div>
        <HouseView address={job.address ?? ""} customerId={job.customer_id} onStreetHref={setStreetHref} />
        <div className="house-actions">
          <a className="btn" href={`tel:${customer?.phone ?? ""}`}>{Icon.phone} Call</a>
          <a className="btn" href={maps} target="_blank" rel="noopener">{Icon.pin} Navigate</a>
          <a className="btn" href={streetHref || streetViewUrl(job.address ?? "", null)} target="_blank" rel="noopener">Street View</a>
        </div>
        {job.status === "completed" && closeoutAsk.reportCard && job.report_card_left == null && <div className="small muted">Report Card left was not recorded.</div>}
        {job.status === "completed" && closeoutAsk.carePlan && job.care_plan_offered == null && <div className="small muted">Care Plan offered was not recorded.</div>}
        {(job.report_card_left != null || job.care_plan_offered != null) && (
          <div className="small">
            {job.report_card_left != null && <div>Report Card left? <b>{job.report_card_left ? "Yes" : "No"}</b></div>}
            {job.care_plan_offered != null && <div>Care Plan offered? <b>{job.care_plan_offered ? "Yes" : "No"}</b></div>}
          </div>
        )}
        <label className="stack" style={{ gap: 6 }}>
          <span className="small bold">Assigned to</span>
          {me.role === "Technician" ? (
            <div className="small"><b>{job.assigned_to || "Unassigned"}</b></div>
          ) : (
            <select className="select" value={job.assigned_to} onChange={(e) => { void store.saveJob({ ...job, assigned_to: e.target.value }).then(() => refresh()).then(() => toast(e.target.value ? `Assigned to ${e.target.value}` : "Marked unassigned")).catch((err) => toast(errMsg(err, "Could not assign"))); }}>
              <option value="">Unassigned</option>
              {team.filter((t) => t.active && t.role !== "Office").map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
              {job.assigned_to && !team.some((t) => t.name === job.assigned_to && t.active) && <option value={job.assigned_to}>{job.assigned_to}</option>}
            </select>
          )}
        </label>
        <label className="stack" style={{ gap: 6 }}>
          <span className="small bold">Job type</span>
          <select className="select" value={job.job_type_id ?? ""} onChange={(e) => { void store.saveJob({ ...job, job_type_id: e.target.value || null }).then(() => refresh()).then(() => toast("Job type saved")).catch((err) => toast(errMsg(err, "Could not save job type"))); }}>
            <option value="">No type</option>
            {jobTypes.filter((t) => t.active !== false || t.id === job.job_type_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          {jobTypes.length === 0 && <span className="small muted">Add types in Settings → Business, such as Diagnostic or Estimate.</span>}
        </label>
        {job.description && (
          <div>
            <div className="small bold">Job notes</div>
            <p className="small" style={{ whiteSpace: "pre-wrap", margin: "4px 0 0" }}>{job.description}</p>
          </div>
        )}
      </div>

      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Private / Internal notes</div>
        <div className="small muted">Only your team can see these. They are not shown on quotes, invoices, PDFs, texts, emails, or the customer portal.</div>
        <textarea className="textarea" rows={3} value={privateNotes ?? job.private_notes ?? ""} onChange={(e) => setPrivateNotes(e.target.value)} placeholder="Gate codes, crew notes, anything the customer should not see" />
        <button className="btn" disabled={privateBusy || (privateNotes ?? job.private_notes ?? "") === (job.private_notes ?? "")} onClick={async () => {
          setPrivateBusy(true);
          try {
            await store.saveJob({ ...job, private_notes: (privateNotes ?? job.private_notes ?? "").trim() });
            await refresh();
            setPrivateNotes(null);
            toast("Internal notes saved");
          } catch (e) {
            toast(errMsg(e, "Could not save internal notes"));
          } finally {
            setPrivateBusy(false);
          }
        }}>{privateBusy ? "Saving..." : "Save internal notes"}</button>
      </div>

      {can("invoices") && <div className="card flush">
        <div className="row between" style={{ padding: "16px 16px 8px" }}>
          <div className="card-title" style={{ margin: 0 }}>Invoices</div>
          <button className="btn sm primary" disabled={Boolean(block)} onClick={() => { if (block) return toast(block); setInvoicing(true); }}>{Icon.plus} Invoice</button>
        </div>
        {jobInvoices.length === 0 && <div className="empty">No invoice yet.{job.status === "completed" && !block ? " This job is complete and ready to invoice." : ""}</div>}
        <div className="list">
          {jobInvoices.map((i) => (
            <div key={i.id} className="list-item" onClick={() => nav(`/invoices/${i.id}`)}>
              <div className="grow"><div className="title">Invoice #{i.number}</div></div>
              <div className="bold num">{money(invoiceTotals(i).total)}</div>
              <InvoiceBadge status={i.status} overdue={isOverdue(i, payments)} />
            </div>
          ))}
        </div>
      </div>}

      <div className="job-actions">
        {(job.status === "scheduled") && <button className="btn grow primary" onClick={() => { const loc = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; }; const start = job.start_at ? loc(job.start_at) : loc(new Date().toISOString()); const end = job.end_at ? loc(job.end_at) : loc(new Date(Date.now() + 2 * 3600_000).toISOString()); setResched({ start, end, tell: Boolean(job.start_at) }); }}>{job.unscheduled || !job.start_at ? "Schedule" : "Reschedule"}</button>}
        <button className="btn grow" onClick={() => setEditing(true)}>Edit job</button>
        <button className="btn grow" onClick={() => downloadIcs(`${job.title}.ics`, buildIcs(job.title, jobEvents([job], customerById)))}>Add to calendar</button>
        {can("estimates") && (jobEstimate
          ? <Link className="btn grow" to={`/estimates/${jobEstimate.id}`}>View estimate</Link>
          : <button className="btn grow" onClick={() => setEstimating(true)}>New estimate</button>)}
        {can("templates") && <button className="btn grow" onClick={async () => { const hours = job.start_at && job.end_at ? Math.max(0.5, (new Date(job.end_at).getTime() - new Date(job.start_at).getTime()) / 3600_000) : 2; await store.saveRow("doc_templates", { kind: "job", name: job.title, trade: "", title: job.title, notes: job.description, items: [], hours }); await refresh(); toast("Saved as a job template"); }}>Save as template</button>}
        {job.status !== "canceled" && job.status !== "completed" && (
          <button className="btn danger grow" onClick={async () => { if (await ask({ title: "Cancel this job?", message: "The job will be marked as canceled.", confirmLabel: "Cancel job", cancelLabel: "Keep job", danger: true })) void setStatus("canceled"); }}>Cancel job</button>
        )}
        {can("settings") && <button className="btn danger grow" onClick={async () => { if (await ask({ title: "Delete this job?", message: "This permanently removes the job and cannot be undone.", confirmLabel: "Delete job", danger: true })) { await store.deleteJob(job.id); await refresh(); nav("/jobs"); } }}>Delete</button>}
      </div>

      {editing && <JobForm job={job} onClose={() => setEditing(false)} />}
      {editCustomer && customer && (
        <CustomerForm
          customer={customer}
          onClose={() => setEditCustomer(false)}
          onSaved={async (saved) => {
            if (saved.address && saved.address !== job.address && job.address === (customer.address || job.address)) {
              try { await store.saveJob({ ...job, address: saved.address }); await refresh(); } catch { /* customer is already saved */ }
            }
          }}
        />
      )}
      {estimating && <EstimateForm customerId={job.customer_id} title={job.title} jobId={job.id} onClose={() => setEstimating(false)} onSaved={(e) => nav(`/estimates/${e.id}`)} />}
      {invoicing && <InvoiceForm jobId={job.id} customerId={job.customer_id} onClose={() => setInvoicing(false)} onSaved={(i) => nav(`/invoices/${i.id}`)} />}
      {resched && (
        <Sheet title="Reschedule job" onClose={() => setResched(null)}>
          <div className="stack">
            <Field label="Starts"><input className="input" type="datetime-local" value={resched.start} onChange={(e) => setResched({ ...resched, start: e.target.value })} /></Field>
            <Field label="Ends"><input className="input" type="datetime-local" value={resched.end} onChange={(e) => setResched({ ...resched, end: e.target.value })} /></Field>
            <label className="row"><input type="checkbox" checked={resched.tell} onChange={(e) => setResched({ ...resched, tell: e.target.checked })} /> Text and email the customer the new time</label>
            <div className="small muted">Your team gets an app notification and an email about the change.</div>
            {quoOn && resched.tell && <div className="small muted">If you text them, it goes out from your Quo number {business.quo_phone_number}.</div>}
            <button className="btn primary block" disabled={reBusy} onClick={async () => {
              const s0 = new Date(resched.start), e0 = new Date(resched.end);
              if (isNaN(s0.getTime()) || isNaN(e0.getTime()) || e0 <= s0) return toast("End must be after the start");
              setReBusy(true);
              try {
                if (supabase) {
                  const { data, error } = await supabase.functions.invoke("job-reschedule", { body: { job_id: job.id, start: s0.toISOString(), end: e0.toISOString(), notify_customer: resched.tell } });
                  if (error) throw error;
                  if (job.unscheduled || !job.start_at) await store.saveJob({ ...job, start_at: s0.toISOString(), end_at: e0.toISOString(), unscheduled: false });
                  toast((data as { texted?: boolean })?.texted ? "Rescheduled. Customer texted." : "Rescheduled");
                } else { await store.saveJob({ ...job, start_at: s0.toISOString(), end_at: e0.toISOString(), unscheduled: false }); toast("Rescheduled"); }
                await refresh(); setResched(null);
              } catch (err) { toast(errMsg(err, "Could not reschedule")); } finally { setReBusy(false); }
            }}>{reBusy ? "Saving..." : "Save new time"}</button>
          </div>
        </Sheet>
      )}
      {timing && (
        <Sheet title={job.status === "completed" ? "Edit time on the job" : "How long did the job take?"} onClose={() => setTiming(false)}>
          <div className="stack">
            <div className="small muted">Quoted time: {fmtDuration(quoted)}</div>
            <div className="grid2 stack-sm">
              <Field label="Hours"><input className="input" inputMode="numeric" value={hrs} onChange={(e) => setHrs(e.target.value.replace(/\D/g, ""))} /></Field>
              <Field label="Minutes">
                <select className="select" value={mins} onChange={(e) => setMins(e.target.value)}>
                  {[0, 15, 30, 45].map((m) => <option key={m} value={m}>{m}</option>)}
                  {![0, 15, 30, 45].includes(Number(mins)) && <option value={mins}>{mins}</option>}
                </select>
              </Field>
            </div>
            {job.status !== "completed" && askCloseout && (
              <div className="stack">
                {closeoutAsk.reportCard && (
                  <>
                    <div className="bold">Report Card left?</div>
                    <div className="seg" style={{ display: "flex" }}>
                      <button type="button" className={cardLeft === true ? "on" : ""} onClick={() => setCardLeft(true)}>Yes</button>
                      <button type="button" className={cardLeft === false ? "on" : ""} onClick={() => setCardLeft(false)}>No</button>
                    </div>
                  </>
                )}
                {closeoutAsk.carePlan && (
                  <>
                    <div className="bold">Care Plan offered?</div>
                    <div className="seg" style={{ display: "flex" }}>
                      <button type="button" className={planOffered === true ? "on" : ""} onClick={() => setPlanOffered(true)}>Yes</button>
                      <button type="button" className={planOffered === false ? "on" : ""} onClick={() => setPlanOffered(false)}>No</button>
                    </div>
                  </>
                )}
                {closeoutRequired(business) && <div className="small muted">{closeoutAsk.reportCard && closeoutAsk.carePlan ? "Both answers are required for this business." : "An answer is required for this business."}</div>}
              </div>
            )}
            <div className="sheet-actions">
              <button className="btn good block" onClick={() => void saveTime(job.status !== "completed")}>{job.status === "completed" ? "Save time" : "Complete job"}</button>
              {job.status !== "completed" && askCloseout && !closeoutRequired(business) && <button className="btn block" onClick={() => void saveTime(true, { card: null, offered: null })}>Complete without answering</button>}
            </div>
          </div>
        </Sheet>
      )}
      {textAsk && (
        <TextRouteSheet phone={textAsk.phone} body={textAsk.body} title={textAsk.title} onClose={() => setTextAsk(null)} onQuo={() => toast("Text sent from your Quo number")} />
      )}
    </div>
  );
}
