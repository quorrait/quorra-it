import DurationField from "../components/DurationField";
import { errMsg } from "../lib/errors";
import { useState } from "react";
import { useData } from "../lib/app";
import { invoiceTotals, lineTotal, money } from "../lib/money";
import { LIBRARY, type LibPack } from "../lib/library";
import { Field, Icon, Sheet, Spinner, useToast, useConfirm } from "../components/ui";
import { LineItemsEditor, type Row, rowsToItems, toRow } from "../components/LineItems";
import { TIER_IDS, TIER_LABEL, TIER_SUMMARY } from "../lib/tiers";
import type { DocTemplate, TemplateKind, TierId, TierTemplate } from "../lib/types";
import JobTypesCard from "../components/JobTypesCard";

const total = (t: DocTemplate) => t.items.reduce((s, i) => s + lineTotal(i), 0);

function TemplateForm({ tpl, kind, onClose }: { tpl?: DocTemplate; kind: TemplateKind; onClose(): void }) {
  const { store, refresh } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [name, setName] = useState(tpl?.name ?? "");
  const [title, setTitle] = useState(tpl?.title ?? "");
  const [notes, setNotes] = useState(tpl?.notes ?? "");
  const [hours, setHours] = useState(String(tpl?.hours ?? 2));
  const [trade, setTrade] = useState(tpl?.trade ?? "");
  const [rows, setRows] = useState<Row[]>(tpl ? tpl.items.map(toRow) : [{ description: "", qty: "1", price: "" }]);
  return (
    <Sheet title={tpl ? "Edit template" : kind === "estimate" ? "New estimate / invoice template" : "New job template"} onClose={onClose}>
      <div className="stack">
        <Field label="Template name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Water heater replacement" /></Field>
        <Field label={kind === "estimate" ? "Default title" : "Default job title"}><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        {kind === "estimate" && <LineItemsEditor rows={rows} setRows={setRows} />}
        {kind === "job" && (
          <DurationField value={hours} onChange={setHours} />
        )}
        <Field label={kind === "estimate" ? "Customer notes / terms" : "Job notes"}><textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        <Field label="Trade (optional)"><input className="input" value={trade} onChange={(e) => setTrade(e.target.value)} placeholder="HVAC" /></Field>
        <button className="btn primary block" onClick={async () => {
          if (!name.trim()) return toast("Name the template");
          await store.saveRow("doc_templates", { id: tpl?.id, kind, name: name.trim(), trade, title, notes, items: kind === "estimate" ? rowsToItems(rows) : [], hours: Number(hours) || 2 });
          await refresh(); toast("Template saved"); onClose();
        }}>Save template</button>
        {tpl && <button className="btn danger block" onClick={async () => { if (await ask({ title: "Delete this template?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true })) { await store.deleteRow("doc_templates", tpl.id); await refresh(); onClose(); } }}>Delete</button>}
      </div>
    </Sheet>
  );
}

function TierOptionForm({ tpl, onClose }: { tpl?: TierTemplate; onClose(): void }) {
  const { store, refresh, tierTemplates } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [jobType, setJobType] = useState(tpl?.job_type ?? "");
  const [active, setActive] = useState<TierId>("good");
  const [names, setNames] = useState<Record<TierId, string>>({
    good: tpl?.tiers?.find((t) => t.id === "good")?.name || TIER_LABEL.good,
    better: tpl?.tiers?.find((t) => t.id === "better")?.name || TIER_LABEL.better,
    best: tpl?.tiers?.find((t) => t.id === "best")?.name || TIER_LABEL.best,
  });
  const [notes, setNotes] = useState<Record<TierId, string>>({
    good: tpl?.tiers?.find((t) => t.id === "good")?.summary ?? "",
    better: tpl?.tiers?.find((t) => t.id === "better")?.summary ?? "",
    best: tpl?.tiers?.find((t) => t.id === "best")?.summary ?? "",
  });
  const [rows, setRows] = useState<Record<TierId, Row[]>>({
    good: (tpl?.tiers?.find((t) => t.id === "good")?.items ?? []).map(toRow),
    better: (tpl?.tiers?.find((t) => t.id === "better")?.items ?? []).map(toRow),
    best: (tpl?.tiers?.find((t) => t.id === "best")?.items ?? []).map(toRow),
  });
  const blank = [{ description: "", qty: "1", price: "" }];
  return (
    <Sheet title={tpl ? "Edit Good / Better / Best" : "New Good / Better / Best"} onClose={onClose}>
      <div className="stack">
        <Field label="Job type"><input className="input" value={jobType} onChange={(e) => setJobType(e.target.value)} placeholder="Water heater" /></Field>
        <p className="small muted">Used when an estimate title matches this job type, and the price book has no Good, Better, and Best group for it. These prices are yours. A line with the same name as a price book item uses the book price when the estimate is filled in.</p>
        <div className="chips wrap">
          {TIER_IDS.map((id) => <button key={id} type="button" className={`chip${active === id ? " on" : ""}`} onClick={() => setActive(id)}>{names[id] || TIER_LABEL[id]} · {money(invoiceTotals({ items: rowsToItems(rows[id].length ? rows[id] : blank), tax_rate: 0 }).total)}</button>)}
        </div>
        <Field label={`${TIER_LABEL[active]} name`}><input className="input" value={names[active]} onChange={(e) => setNames({ ...names, [active]: e.target.value })} /></Field>
        <Field label="Short description"><input className="input" value={notes[active]} onChange={(e) => setNotes({ ...notes, [active]: e.target.value })} placeholder={TIER_SUMMARY[active]} /></Field>
        <LineItemsEditor rows={rows[active].length ? rows[active] : blank} setRows={(r) => setRows({ ...rows, [active]: r })} />
        <button className="btn primary block" onClick={async () => {
          const name = jobType.trim();
          if (!name) return toast("Name the job type");
          if (name.length > 80) return toast("Keep the job type under 80 characters");
          if (tierTemplates.some((t) => t.id !== tpl?.id && t.job_type.trim().toLowerCase() === name.toLowerCase())) return toast("You already have a template for this job type");
          const tiers = TIER_IDS.map((id) => ({ id, name: names[id].trim() || TIER_LABEL[id], summary: notes[id].trim(), items: rowsToItems(rows[id]) }));
          if (tiers.some((t) => t.items.length === 0)) return toast("Each option needs at least one line item");
          try {
            await store.saveRow("tier_templates", { id: tpl?.id, job_type: name, tiers });
            await refresh();
            toast("Template saved");
            onClose();
          } catch (e) { toast(errMsg(e, "Could not save (is migration 0074 run?)")); }
        }}>Save template</button>
        {tpl && <button className="btn danger block" onClick={async () => { if (await ask({ title: "Delete this template?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true })) { await store.deleteRow("tier_templates", tpl.id); await refresh(); onClose(); } }}>Delete</button>}
      </div>
    </Sheet>
  );
}

export default function Templates() {
  const { loading, docTemplates, tierTemplates, priceItems, store, refresh } = useData();
  const toast = useToast();
  const [edit, setEdit] = useState<{ tpl?: DocTemplate; kind: TemplateKind } | null>(null);
  const [tierEdit, setTierEdit] = useState<TierTemplate | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  if (loading) return <Spinner />;

  async function addPack(p: LibPack, what: "items" | "templates" | "both") {
    setBusy(true);
    try {
      let a = 0, b = 0;
      if (what !== "templates") {
        const have = new Set(priceItems.map((x) => x.name.toLowerCase()));
        for (const it of p.items) if (!have.has(it.name.toLowerCase())) { await store.saveRow("price_items", { name: it.name, description: it.description, category: it.category, unit_cents: Math.round(it.price * 100), cost_cents: Math.round(it.cost * 100) }); a++; }
      }
      if (what !== "items") {
        const have = new Set(docTemplates.map((x) => x.name.toLowerCase()));
        for (const t of p.templates) if (!have.has(t.name.toLowerCase())) { await store.saveRow("doc_templates", { kind: t.kind, name: t.name, trade: p.trade, title: t.title, notes: t.notes, hours: t.hours, items: t.items.map((i) => ({ description: i.description, qty: i.qty, unit_cents: Math.round(i.price * 100) })) }); b++; }
      }
      await refresh();
      toast(`Added ${a} price book items and ${b} templates`);
    } catch (e) { toast(errMsg(e, "Could not add (is migration 0004 run?)")); }
    finally { setBusy(false); }
  }

  const est = docTemplates.filter((t) => t.kind === "estimate");
  const jobs = docTemplates.filter((t) => t.kind === "job");
  const Section = ({ title, kind, list }: { title: string; kind: TemplateKind; list: DocTemplate[] }) => (
    <div className="card flush">
      <div className="row between" style={{ padding: "14px 16px 6px" }}>
        <div className="card-title" style={{ margin: 0 }}>{title}</div>
        <button className="btn sm primary" onClick={() => setEdit({ kind })}>{Icon.plus} New</button>
      </div>
      {list.length === 0 && <div className="empty">None yet. Add a starter pack below or create your own.</div>}
      <div className="list">
        {list.map((t) => (
          <div key={t.id} className="list-item" onClick={() => setEdit({ tpl: t, kind })}>
            <div className="grow"><div className="title">{t.name}</div><div className="small muted">{t.trade ? `${t.trade} · ` : ""}{kind === "estimate" ? `${t.items.length} items` : `${t.hours} hrs`}</div></div>
            {kind === "estimate" && <div className="bold num">{money(total(t))}</div>}
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="stack">
      <div className="page-head"><div><h1 className="page-title">Templates</h1><p className="page-sub">Reusable estimates, invoices, jobs, and Good / Better / Best options. Pick one when you create a new estimate, invoice or job.</p></div></div>
      <Section title="Estimate & invoice templates" kind="estimate" list={est} />
      <Section title="Job templates" kind="job" list={jobs} />
      <p className="small muted" style={{ margin: 0 }}>A job template still fills the title, notes, and time. Name it the same as a job type, or link it from the job type, and the new job picks it up. Good/Better/Best templates are unchanged and still match the estimate title.</p>
      <JobTypesCard />

      <div className="card flush">
        <div className="row between" style={{ padding: "14px 16px 6px" }}>
          <div className="card-title" style={{ margin: 0 }}>Good / Better / Best</div>
          <button className="btn sm primary" onClick={() => setTierEdit("new")}>{Icon.plus} New</button>
        </div>
        <p className="small muted" style={{ padding: "0 16px 8px" }}>One template per job type, such as Water heater. It fills an estimate when the price book has no option group for that job, instead of the area price guide.</p>
        {tierTemplates.length === 0 && <div className="empty">None yet. Add the three options you want suggested for a job type.</div>}
        <div className="list">
          {tierTemplates.map((t) => (
            <div key={t.id} className="list-item" onClick={() => setTierEdit(t)}>
              <div className="grow"><div className="title">{t.job_type}</div><div className="small muted">Good, Better, and Best</div></div>
            </div>
          ))}
        </div>
      </div>

      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Starter library</div>
        <p className="small muted">One tap adds standard services, parts and ready-made templates for your trade. Prices are typical starting points, so edit them to match your rates. Items you already have are skipped.</p>
        {LIBRARY.map((p) => (
          <div key={p.trade} className="row between wrap" style={{ borderTop: "1px solid var(--line)", paddingTop: 10 }}>
            <div><div className="bold">{p.trade}</div><div className="small muted">{p.blurb} · {p.items.length} price items · {p.templates.length} templates</div></div>
            <button className="btn sm primary" disabled={busy} onClick={() => addPack(p, "both")}>Add pack</button>
          </div>
        ))}
      </div>
      {edit && <TemplateForm tpl={edit.tpl} kind={edit.kind} onClose={() => setEdit(null)} />}
      {tierEdit && <TierOptionForm tpl={tierEdit === "new" ? undefined : tierEdit} onClose={() => setTierEdit(null)} />}
    </div>
  );
}
