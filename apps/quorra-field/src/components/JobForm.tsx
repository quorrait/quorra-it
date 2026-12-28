import { FlagBanner, useBlockedGuard } from "./FlagBanner";
import DurationField from "./DurationField";
import { errMsg } from "../lib/errors";
import { useState } from "react";
import { Field, Sheet, useToast } from "./ui";
import { useData } from "../lib/app";
import type { Job } from "../lib/types";
import TemplatePicker from "./TemplatePicker";
import { addDays, fromLocalInput, snapTime, timeOptions, toInputDate, toLocalInput } from "../lib/dates";
import { ensureChecklist } from "../lib/checklistStore";
import { takeQuoContactWarning } from "../lib/quoSync";

const NEW = "__new__";

export default function JobForm({ job, defaultStart, defaultCustomer, defaultTitle, fromLead, onClose, onSaved }: {
  job?: Job;
  defaultStart?: Date;
  defaultCustomer?: string;
  defaultTitle?: string;
  fromLead?: boolean; // the caller already tracks this job as a lead

  onClose(): void;
  onSaved?(j: Job): void;
}) {
  const { store, customers, team, estimates, refresh, jobTypes, docTemplates, checklistReady, me } = useData();
  const toast = useToast();

  const start0 = job?.start_at ? new Date(job.start_at) : defaultStart ?? (() => { const d = new Date(); d.setHours(d.getHours() + 1, 0, 0, 0); return d; })();
  const hrs0 = job?.start_at && job.end_at ? Math.max(0.5, (new Date(job.end_at).getTime() - new Date(job.start_at).getTime()) / 3600_000) : 2;

  const [customerId, setCustomerId] = useState(job?.customer_id ?? defaultCustomer ?? NEW);
  const [newFirst, setNewFirst] = useState("");
  const [newLast, setNewLast] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [title, setTitle] = useState(job?.title ?? defaultTitle ?? "");
  const [jobTypeId, setJobTypeId] = useState(job?.job_type_id ?? "");
  const [description, setDescription] = useState(job?.description ?? "");
  const [privateNotes, setPrivateNotes] = useState(job?.private_notes ?? "");
  const [address, setAddress] = useState(job?.address ?? customers.find((c) => c.id === defaultCustomer)?.address ?? "");
  const init = toLocalInput(start0.toISOString());
  const [date, setDate] = useState(init.slice(0, 10));
  const [time, setTime] = useState(snapTime(init.slice(11, 16)));
  const startLocal = `${date}T${time}`;
  const [hours, setHours] = useState(String(hrs0));
  const [allDay, setAllDay] = useState(false);
  const [later, setLater] = useState(false);
  const { business } = useData();
  function toggleAllDay(on: boolean) {
    setAllDay(on);
    if (!on) return;
    // Block the whole working day from the business hours (default 8 to 5).
    const dh = business.hours?.days?.[new Date(`${date}T12:00`).getDay()];
    const [sh, sm] = (dh?.open ? dh.start : "08:00").split(":").map(Number), [eh, em] = (dh?.open ? dh.end : "17:00").split(":").map(Number);
    setTime(`${String(sh).padStart(2, "0")}:${String(sm).padStart(2, "0")}`);
    setHours(String(+((eh * 60 + em - sh * 60 - sm) / 60).toFixed(2)));
  }
  const techLocked = me.role === "Technician";
  const [assigned, setAssigned] = useState(job?.assigned_to ?? (techLocked ? me.name : ""));
  const [busy, setBusy] = useState(false);

  function pickType(id: string) {
    const prev = jobTypes.find((t) => t.id === jobTypeId);
    const type = jobTypes.find((t) => t.id === id);
    setJobTypeId(id);
    if (!type) return;
    const linked = type.doc_template_id ? docTemplates.find((t) => t.id === type.doc_template_id && t.kind === "job") : undefined;
    const named = docTemplates.find((t) => t.kind === "job" && t.name.trim().toLowerCase() === type.name.trim().toLowerCase());
    const tpl = linked ?? named;
    const nextTitle = (tpl?.title || type.name).trim();
    if (!title.trim() || (prev && (title.trim() === prev.name || title.trim() === (docTemplates.find((t) => t.id === prev.doc_template_id)?.title || prev.name)))) setTitle(nextTitle);
    if (!description.trim() && tpl?.notes) setDescription(tpl.notes);
    if (!job && tpl?.hours) setHours(String(tpl.hours));
  }

  function pickCustomer(id: string) {
    setCustomerId(id);
    const c = customers.find((x) => x.id === id);
    if (c && !address) setAddress(c.address);
    if (c && address === customers.find((x) => x.id === customerId)?.address) setAddress(c.address);
  }

  const guard = useBlockedGuard();
  async function save() {
    if (!title.trim()) return toast("Add a job title");
    if (!job && !(await guard(customers.find((x) => x.id === customerId)))) return;
    if (customerId === NEW && !`${newFirst} ${newLast}`.trim()) return toast("Add the customer's first or last name");
    setBusy(true);
    try {
      let cid = customerId;
      if (cid === NEW) {
        const c = await store.saveCustomer({ first_name: newFirst.trim(), last_name: newLast.trim(), name: `${newFirst} ${newLast}`.trim(), phone: newPhone.trim(), email: newEmail.trim(), address, notes: "" });
        cid = c.id;
        const quoWarn = takeQuoContactWarning();
        if (quoWarn) toast(quoWarn);
      }
      const newFullName = `${newFirst} ${newLast}`.trim();
      if (later && !job && !fromLead) {
        // Not scheduled yet: keep it as an open lead. Scheduling it from Leads turns it into a work order.
        const c = customers.find((x) => x.id === cid) ?? { name: newFullName, phone: newPhone.trim(), email: newEmail.trim(), address };
        await store.saveRow("leads", { name: c.name, phone: c.phone, email: c.email, address: address || c.address, source: "Added job", service: title.trim(), value_cents: 0, stage: "new", notes: description, customer_id: cid, estimate_id: null, job_id: null, created_at: new Date().toISOString() });
        await refresh(); toast("Saved as an open lead. Schedule it from Leads when ready."); onClose();
        return;
      }
      const startIso = fromLocalInput(startLocal);
      const endIso = new Date(new Date(startIso).getTime() + Number(hours) * 3600_000).toISOString();
      const saved = await store.saveJob({
        ...(job ?? {}),
        id: job?.id,
        customer_id: cid,
        title: title.trim(),
        description,
        private_notes: privateNotes,
        address,
        status: job?.status ?? "scheduled",
        start_at: startIso,
        end_at: endIso,
        assigned_to: techLocked ? me.name : assigned.trim(),
        ...((checklistReady || jobTypes.length > 0) ? { job_type_id: jobTypeId || null } : {}),
        ...(job?.unscheduled ? { unscheduled: false } : {}),
      });
      if (checklistReady && saved.job_type_id) await ensureChecklist(store, saved.id).catch(() => undefined);
      if (!job && !fromLead) {
        // A new job starts as an open lead and moves down the line. If the customer already has a quote, it picks up from there.
        const c = customers.find((x) => x.id === cid) ?? { name: newFullName, phone: newPhone.trim(), email: newEmail.trim(), address };
        const mine = estimates.filter((e) => e.customer_id === cid && !e.job_id && e.status !== "declined").sort((a, b) => (b.issued_at ?? "").localeCompare(a.issued_at ?? ""));
        const est = mine.find((e) => e.status === "approved") ?? mine.find((e) => e.status === "sent");
        const stage = est?.status === "approved" ? "work_order" : est ? "quote_sent" : "new";
        try {
          await store.saveRow("leads", { name: c.name, phone: c.phone, email: c.email, address: address || c.address, source: "Added job", service: title.trim(), value_cents: 0, stage, notes: "", customer_id: cid, estimate_id: est?.id ?? null, job_id: saved.id, created_at: new Date().toISOString() });
        } catch (e) { toast(errMsg(e, "The job is saved, but it could not be added to Leads")); }
      }
      await refresh();
      toast(job ? "Job updated" : "Job scheduled");
      // Close first so a parent that clears ?new=1 does not replace the navigation to the new job.
      onClose();
      onSaved?.(saved);
    } catch (e) {
      toast(errMsg(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={job ? "Edit job" : "New job"} onClose={onClose}>
      <div className="stack">
        {!job && <TemplatePicker kind="job" onPick={(t) => { setTitle(t.title || t.name); setDescription(t.notes); setHours(String(t.hours)); const match = jobTypes.find((type) => type.active !== false && type.name.trim().toLowerCase() === (t.name || t.title || "").trim().toLowerCase()); if (match) setJobTypeId(match.id); }} />}
        {(checklistReady || jobTypes.length > 0) && (
          <Field label="Job type">
            <select className="select" value={jobTypeId} onChange={(e) => pickType(e.target.value)}>
              <option value="">No type</option>
              {jobTypes.filter((t) => t.active !== false || t.id === jobTypeId).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name)).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            {jobTypes.length === 0 && <div className="small muted" style={{ marginTop: 6 }}>Add types in Settings → Business → Job types and checklists, such as Diagnostic or Estimate.</div>}
            {jobTypes.length > 0 && (
              <div className="chips wrap" style={{ marginTop: 8 }}>
                {jobTypes.filter((t) => t.active !== false || t.id === jobTypeId).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name)).map((t) => (
                  <button key={t.id} type="button" className={`chip${jobTypeId === t.id ? " on" : ""}`} onClick={() => pickType(t.id)}>{t.name}</button>
                ))}
              </div>
            )}
          </Field>
        )}
        <FlagBanner c={customers.find((x) => x.id === customerId)} />
        <Field label="Customer">
          <select className="select" value={customerId} onChange={(e) => pickCustomer(e.target.value)}>
            <option value={NEW}>+ New customer</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        {customerId === NEW && (
          <div className="grid2 stack-sm">
            <Field label="First name"><input className="input" value={newFirst} onChange={(e) => setNewFirst(e.target.value)} placeholder="Jane" /></Field>
            <Field label="Last name"><input className="input" value={newLast} onChange={(e) => setNewLast(e.target.value)} placeholder="Smith" /></Field>
            <Field label="Phone"><input className="input" type="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="(916) 555-0100" /></Field>
            <Field label="Email (optional)"><input className="input" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="name@email.com" /></Field>
          </div>
        )}
        <Field label="Job title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. AC repair, water heater replacement" />
        </Field>
        <Field label="Address">
          <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Job site address" />
        </Field>
        {!job && !fromLead && <label className="check-row"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Not scheduled yet (keep as an open lead)</label>}
        <Field label="Date">
          <input className="input" type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <div className="chips" style={{ marginTop: 8 }}>
            {([["Today", 0], ["Tomorrow", 1], ["In 1 week", 7]] as [string, number][]).map(([l, n]) => (
              <button key={l} type="button" className={`chip${date === toInputDate(addDays(new Date(), n)) ? " on" : ""}`} onClick={() => setDate(toInputDate(addDays(new Date(), n)))}>{l}</button>
            ))}
          </div>
        </Field>
        <div>
          <Field label="Start time">
            <select className="select" value={time} onChange={(e) => setTime(e.target.value)}>
              {timeOptions.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
            </select>
          </Field>
        </div>
        <label className="check-row"><input type="checkbox" checked={allDay} onChange={(e) => toggleAllDay(e.target.checked)} /> All day (blocks your whole working day)</label>
        {!allDay && <DurationField value={hours} onChange={setHours} />}
        {allDay && <div className="small muted">Starts at {time} and runs {hours} hours. Uncheck to set a shorter job, or use a longer duration for multi-day work.</div>}
        <Field label="Assigned to">
          <select className="select" value={techLocked ? me.name : assigned} onChange={(e) => setAssigned(e.target.value)} disabled={techLocked}>
            {!techLocked && <option value="">Unassigned</option>}
            {team.filter((t) => t.active && t.role !== "Office").map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
            {assigned && !team.some((t) => t.name === assigned && t.active) && <option value={assigned}>{assigned}</option>}
          </select>
        </Field>
        <Field label="Notes">
          <textarea className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Access instructions, issue reported by the customer, parts needed" />
        </Field>
        <Field label="Private / Internal notes">
          <textarea className="textarea" value={privateNotes} onChange={(e) => setPrivateNotes(e.target.value)} placeholder="Only your team sees these. Not shown to the customer." />
        </Field>
        <button className="btn primary block" onClick={save} disabled={busy}>{busy ? "Saving..." : job ? "Save changes" : "Schedule job"}</button>
      </div>
    </Sheet>
  );
}
