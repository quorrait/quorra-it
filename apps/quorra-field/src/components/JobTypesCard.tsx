import { useState } from "react";
import { useData } from "../lib/app";
import { CARE_PLAN_YEARLY_EXAMPLE } from "../lib/checklist";
import { ensureChecklist } from "../lib/checklistStore";
import { hasSupabase } from "../lib/supabase";
import { errMsg } from "../lib/errors";
import type { ChecklistItemKind, ChecklistTemplate, ChecklistTemplateItem, JobType } from "../lib/types";
import { Field, Sheet, useConfirm, useToast } from "./ui";

type DraftItem = {
  key: string;
  label: string;
  section: string;
  kind: ChecklistItemKind;
  unit: string;
  attention: string;
  guidanceAt: string;
  guidance: string;
};

const blankItem = (): DraftItem => ({
  key: crypto.randomUUID(), label: "", section: "", kind: "choice", unit: "", attention: "", guidanceAt: "", guidance: "",
});

function numOrNull(value: string): number | null {
  const t = value.trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Job types and the checklist on each type. Shown in Settings and on Templates. */
export default function JobTypesCard() {
  const { jobTypes, checklistTemplates, checklistTemplateItems, docTemplates, tierTemplates, jobs, store, refresh, checklistReady } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [edit, setEdit] = useState<JobType | "new" | null>(null);
  const [busy, setBusy] = useState(false);

  async function importExample() {
    if (jobTypes.some((t) => t.name.trim().toLowerCase() === CARE_PLAN_YEARLY_EXAMPLE.name.toLowerCase())) {
      toast("You already have this job type. Edit it instead of importing it again.");
      return;
    }
    setBusy(true);
    try {
      const sort = jobTypes.reduce((n, t) => Math.max(n, t.sort_order ?? 0), 0) + 1;
      const type = await store.saveRow("job_types", { name: CARE_PLAN_YEARLY_EXAMPLE.name, active: true, sort_order: sort, doc_template_id: null });
      try {
        const tpl = await store.saveRow("checklist_templates", { job_type_id: type.id, name: type.name, required: true, report_title: CARE_PLAN_YEARLY_EXAMPLE.reportTitle });
        for (const item of CARE_PLAN_YEARLY_EXAMPLE.items) {
          await store.saveRow("checklist_template_items", { template_id: tpl.id, ...item });
        }
      } catch (e) {
        await store.deleteRow("job_types", type.id).catch(() => undefined);
        throw e;
      }
      await refresh();
      toast("Imported. Edit the items so they match how your team works.");
    } catch (e) {
      toast(errMsg(e, "Could not import. Apply the latest database update first."));
    } finally {
      setBusy(false);
    }
  }

  const ordered = [...jobTypes].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name));

  return (
    <div className="card stack">
      <div className="card-title" style={{ margin: 0 }}>Job types and checklists</div>
      <p className="small muted" style={{ margin: 0 }}>
        A job type is optional. Jobs without one stay as they are. A checklist on a type can be required before the job is completed, invoiced, or paid.
        A Good/Better/Best template or a job template with the same name still fills estimates and new jobs.
      </p>
      {!checklistReady && <div className="notice">Job types are ready after the latest database update is applied. Nothing here is saved until then.</div>}
      <div className="stack" style={{ gap: 6 }}>
        <button className="btn primary" type="button" disabled={busy || !checklistReady} onClick={() => void importExample()}>Import Care Plan - Yearly Visit</button>
        <div className="small muted">{CARE_PLAN_YEARLY_EXAMPLE.label} Nothing is added until you tap Import.</div>
      </div>
      {ordered.length === 0 && <div className="empty">No job types yet.</div>}
      <div className="list">
        {ordered.map((t) => {
          const tpl = checklistTemplates.find((c) => c.job_type_id === t.id);
          const count = tpl ? checklistTemplateItems.filter((i) => i.template_id === tpl.id).length : 0;
          return (
            <button key={t.id} className="list-item" type="button" onClick={() => setEdit(t)} style={{ width: "100%", textAlign: "left", background: "transparent", border: 0 }}>
              <div className="grow">
                <div className="title">{t.name} {!t.active && <span className="badge gray">Hidden</span>}</div>
                <div className="small muted">{tpl ? `${count} checklist item${count === 1 ? "" : "s"}${tpl.required ? " · required" : " · optional"}` : "No checklist"}</div>
              </div>
            </button>
          );
        })}
      </div>
      {checklistReady && <button className="btn" type="button" onClick={() => setEdit("new")}>Add a job type</button>}
      {edit && (
        <TypeEditor
          type={edit === "new" ? undefined : edit}
          template={edit === "new" ? undefined : checklistTemplates.find((c) => c.job_type_id === edit.id)}
          items={edit === "new" ? [] : checklistTemplateItems.filter((i) => checklistTemplates.some((c) => c.id === i.template_id && c.job_type_id === (edit as JobType).id))}
          onClose={() => setEdit(null)}
          onDelete={async (type) => {
            if (!(await ask({ title: "Delete this job type?", message: "Jobs that used it keep their title and lose the type. A checklist already started on a job stays on that job.", confirmLabel: "Delete", danger: true }))) return;
            const tpl = checklistTemplates.find((c) => c.job_type_id === type.id);
            if (tpl) {
              for (const item of checklistTemplateItems.filter((i) => i.template_id === tpl.id)) await store.deleteRow("checklist_template_items", item.id);
              await store.deleteRow("checklist_templates", tpl.id);
            }
            for (const job of jobs.filter((j) => j.job_type_id === type.id)) await store.saveJob({ ...job, job_type_id: null });
            await store.deleteRow("job_types", type.id);
            await refresh();
            setEdit(null);
            toast("Job type deleted");
          }}
        />
      )}
    </div>
  );
}

function TypeEditor({ type, template, items, onClose, onDelete }: {
  type?: JobType;
  template?: ChecklistTemplate;
  items: ChecklistTemplateItem[];
  onClose(): void;
  onDelete(type: JobType): Promise<void>;
}) {
  const { jobTypes, docTemplates, tierTemplates, jobs, store, refresh } = useData();
  const toast = useToast();
  const [name, setName] = useState(type?.name ?? "");
  const [active, setActive] = useState(type?.active !== false);
  const [docId, setDocId] = useState(type?.doc_template_id ?? "");
  const [required, setRequired] = useState(template?.required !== false);
  const [reportTitle, setReportTitle] = useState(template?.report_title ?? "");
  const [rows, setRows] = useState<DraftItem[]>(items.length ? items.slice().sort((a, b) => a.sort_order - b.sort_order).map((i) => ({
    key: i.id, label: i.label, section: i.section ?? "", kind: i.kind,
    unit: i.unit ?? "", attention: i.attention_above == null ? "" : String(i.attention_above),
    guidanceAt: i.guidance_above == null ? "" : String(i.guidance_above), guidance: i.guidance_text ?? "",
  })) : [blankItem()]);
  const [busy, setBusy] = useState(false);
  const jobDocs = docTemplates.filter((t) => t.kind === "job");
  const tier = tierTemplates.find((t) => t.job_type.trim().toLowerCase() === name.trim().toLowerCase());

  function move(index: number, dir: -1 | 1) {
    const next = index + dir;
    if (next < 0 || next >= rows.length) return;
    const copy = rows.slice();
    const [row] = copy.splice(index, 1);
    copy.splice(next, 0, row);
    setRows(copy);
  }

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) return toast("Name the job type");
    if (jobTypes.some((t) => t.id !== type?.id && t.name.trim().toLowerCase() === trimmed.toLowerCase())) return toast("You already have a job type with this name");
    const cleaned = rows.map((r) => ({ ...r, label: r.label.trim(), section: r.section.trim() })).filter((r) => r.label);
    if (required && cleaned.length === 0) return toast("Add at least one checklist item, or turn off Required");
    for (const row of cleaned) {
      if (row.kind === "number" && !row.unit.trim()) return toast(`${row.label} needs a unit, such as PSI`);
      if (row.kind === "number" && row.attention.trim() && numOrNull(row.attention) == null) return toast(`${row.label}: the Needs attention number is not valid`);
      if (row.kind === "number" && row.guidanceAt.trim() && numOrNull(row.guidanceAt) == null) return toast(`${row.label}: the guidance number is not valid`);
      if (row.kind === "number" && numOrNull(row.guidanceAt) != null && !row.guidance.trim()) return toast(`${row.label} needs the guidance message`);
    }
    setBusy(true);
    try {
      const saved = await store.saveRow("job_types", {
        id: type?.id, name: trimmed, active, sort_order: type?.sort_order ?? jobTypes.length + 1, doc_template_id: docId || null,
        duration_minutes: type?.duration_minutes ?? null,
        booking_price_label: type?.booking_price_label ?? null,
        booking_description: type?.booking_description ?? null,
      });
      const tpl = await store.saveRow("checklist_templates", {
        id: template?.id, job_type_id: saved.id, name: trimmed, required, report_title: reportTitle.trim(),
      });
      for (const old of items) await store.deleteRow("checklist_template_items", old.id);
      for (let i = 0; i < cleaned.length; i++) {
        const row = cleaned[i];
        const number = row.kind === "number";
        await store.saveRow("checklist_template_items", {
          template_id: tpl.id,
          label: row.label,
          section: row.section,
          sort_order: i,
          kind: row.kind,
          unit: number ? row.unit.trim() : "",
          attention_above: number ? numOrNull(row.attention) : null,
          guidance_above: number ? numOrNull(row.guidanceAt) : null,
          guidance_text: number ? row.guidance.trim() : "",
        });
      }
      if (!hasSupabase) {
        for (const job of jobs) {
          if (job.job_type_id === saved.id && job.status !== "completed" && job.status !== "canceled") await ensureChecklist(store, job.id, true);
        }
      }
      await refresh();
      toast("Job type saved");
      onClose();
    } catch (e) {
      toast(errMsg(e, "Could not save the job type"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={type ? "Edit job type" : "New job type"} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Care Plan - Yearly Visit" /></Field>
        <label className="check-row"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Show in the job form</label>
        <Field label="Job template (optional)">
          <select className="select" value={docId} onChange={(e) => setDocId(e.target.value)}>
            <option value="">None</option>
            {jobDocs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <div className="small muted">Picking this type on a new job fills the title, notes, and time from that template when those are still empty. A template with the same name is used when none is picked here.</div>
        {tier && <div className="notice">Estimates already use your Good/Better/Best template named “{tier.job_type}” when the title matches.</div>}
        <label className="check-row"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Required before the job can be completed, invoiced, or paid</label>
        <Field label="Report title"><input className="input" value={reportTitle} onChange={(e) => setReportTitle(e.target.value)} placeholder="Whole-Home Plumbing Health Report" /></Field>
        <div className="small muted">Printed on the report when the checklist is submitted. Leave it blank to use the job type name.</div>
        <div className="bold">Checklist items</div>
        <div className="small muted">A choice has four answers. Needs attention needs a note and a photo. N/A needs a reason. Good with a note needs a note. A number can mark Needs attention over a value, or show a message over a value.</div>
        {rows.map((row, index) => (
          <div key={row.key} className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
            <Field label="Item"><input className="input" value={row.label} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, label: e.target.value } : r))} placeholder="Main shutoff valve" /></Field>
            <div className="grid2 stack-sm">
              <Field label="Section (optional)"><input className="input" value={row.section} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, section: e.target.value } : r))} placeholder="Water heater" /></Field>
              <Field label="Kind">
                <select className="select" value={row.kind} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, kind: e.target.value as ChecklistItemKind } : r))}>
                  <option value="choice">Choice</option>
                  <option value="number">Number</option>
                </select>
              </Field>
            </div>
            {row.kind === "number" && (
              <>
                <Field label="Unit"><input className="input" value={row.unit} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, unit: e.target.value } : r))} placeholder="PSI" /></Field>
                <Field label="Over this value, mark Needs attention (optional)"><input className="input" inputMode="decimal" value={row.attention} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, attention: e.target.value } : r))} placeholder="80" /></Field>
                <Field label="Over this value, show a message (optional)"><input className="input" inputMode="decimal" value={row.guidanceAt} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, guidanceAt: e.target.value } : r))} placeholder="12" /></Field>
                <Field label="Message"><input className="input" value={row.guidance} onChange={(e) => setRows(rows.map((r) => r.key === row.key ? { ...r, guidance: e.target.value } : r))} placeholder="Visual safety check only - do not flush" /></Field>
              </>
            )}
            <div className="row wrap">
              <button className="btn sm" type="button" onClick={() => move(index, -1)} disabled={index === 0}>Up</button>
              <button className="btn sm" type="button" onClick={() => move(index, 1)} disabled={index === rows.length - 1}>Down</button>
              <button className="btn sm danger" type="button" onClick={() => setRows(rows.filter((r) => r.key !== row.key))}>Remove</button>
            </div>
          </div>
        ))}
        <button className="btn" type="button" onClick={() => setRows([...rows, blankItem()])}>Add item</button>
        <button className="btn primary block" type="button" disabled={busy} onClick={() => void save()}>{busy ? "Saving..." : "Save job type"}</button>
        {type && <button className="btn danger block" type="button" onClick={() => void onDelete(type)}>Delete job type</button>}
      </div>
    </Sheet>
  );
}
