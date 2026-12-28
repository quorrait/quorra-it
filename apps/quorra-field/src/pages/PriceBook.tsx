import { useState } from "react";
import { useSearchLog } from "../lib/activity";
import { useData } from "../lib/app";
import { money } from "../lib/money";
import { Field, Icon, Sheet, Spinner, useToast, useConfirm } from "../components/ui";
import { centsToStr, strToCents } from "../components/LineItems";
import type { PriceCategory, PriceItem } from "../lib/types";

const CATS: PriceCategory[] = ["Labor", "Material", "Service", "Equipment"];

function ItemForm({ item, onClose }: { item?: PriceItem; onClose(): void }) {
  const { store, refresh } = useData();
  const toast = useToast();
  const ask = useConfirm();
  const [f, setF] = useState({
    name: item?.name ?? "", description: item?.description ?? "", category: item?.category ?? ("Service" as PriceCategory),
    price: centsToStr(item?.unit_cents ?? 0), cost: centsToStr(item?.cost_cents ?? 0),
    tier_group: item?.tier_group ?? "", tier_rank: item?.tier_rank ? String(item.tier_rank) : "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Sheet title={item ? "Edit item" : "New price book item"} onClose={onClose}>
      <div className="stack">
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} /></Field>
        <Field label="Description"><input className="input" value={f.description} onChange={set("description")} /></Field>
        <Field label="Category"><select className="select" value={f.category} onChange={set("category")}>{CATS.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <div className="grid2 stack-sm">
          <Field label="Customer price ($)"><input className="input" inputMode="decimal" value={f.price} onChange={set("price")} /></Field>
          <Field label="Your cost ($)"><input className="input" inputMode="decimal" value={f.cost} onChange={set("cost")} /></Field>
        </div>
        <div className="grid2 stack-sm">
          <Field label="Option group"><input className="input" value={f.tier_group} onChange={set("tier_group")} placeholder="Water heater (optional)" /></Field>
          <Field label="Level">
            <select className="select" value={f.tier_rank} onChange={set("tier_rank")}>
              <option value="">None</option>
              <option value="1">Good</option>
              <option value="2">Better</option>
              <option value="3">Best</option>
            </select>
          </Field>
        </div>
        <p className="small muted">Optional. Items in the same option group become the Good, Better, and Best choices when an estimate suggests options. A template under Templates is used when no option group matches. Leave both blank if this item stands alone.</p>
        <button className="btn primary block" onClick={async () => {
          if (!f.name.trim()) return toast("Add a name");
          const group = f.tier_group.trim();
          const rank = f.tier_rank === "1" || f.tier_rank === "2" || f.tier_rank === "3" ? Number(f.tier_rank) : null;
          // Older databases have no group columns. Only send them once someone sets one, or clears one that was saved.
          const grouping = group || rank || item?.tier_group || item?.tier_rank
            ? { tier_group: group || null, tier_rank: rank }
            : {};
          await store.saveRow("price_items", { id: item?.id, name: f.name.trim(), description: f.description, category: f.category, unit_cents: strToCents(f.price), cost_cents: strToCents(f.cost), ...grouping });
          await refresh(); toast("Saved"); onClose();
        }}>Save</button>
        {item && <button className="btn danger block" onClick={async () => { if (await ask({ title: "Delete this item?", message: "This cannot be undone.", confirmLabel: "Delete", danger: true })) { await store.deleteRow("price_items", item.id); await refresh(); onClose(); } }}>Delete</button>}
      </div>
    </Sheet>
  );
}

export default function PriceBook() {
  const { loading, priceItems } = useData();
  const [q, setQ] = useState("");
  useSearchLog(q);
  const [cat, setCat] = useState<"all" | PriceCategory>("all");
  const [edit, setEdit] = useState<PriceItem | "new" | null>(null);
  if (loading) return <Spinner />;
  const rows = priceItems
    .filter((p) => (cat === "all" || p.category === cat) && (p.name + p.description).toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1 className="page-title">Price book</h1><p className="page-sub">Your standard services and parts. Pick them when building estimates and invoices.</p></div>
        <button className="btn primary" onClick={() => setEdit("new")}>{Icon.plus} Add item</button>
      </div>
      <input aria-label="Search" className="input" placeholder="Search price book" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="chips">
        {(["all", ...CATS] as const).map((c) => <button key={c} className={`chip${cat === c ? " on" : ""}`} onClick={() => setCat(c)}>{c === "all" ? "All" : c}</button>)}
      </div>
      <div className="card flush">
        {rows.length === 0 ? <div className="empty">No items</div> : (
          <table className="tbl tbl-cards">
            <thead><tr><th>Item</th><th>Category</th><th className="r">Price</th><th className="r">Cost</th><th className="r">Margin</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} style={{ cursor: "pointer" }} onClick={() => setEdit(p)}>
                  <td data-label="Item"><div className="bold">{p.name}</div><div className="small muted">{p.description}</div>{p.tier_group ? <div className="small muted">{p.tier_group}{p.tier_rank === 1 ? " · Good" : p.tier_rank === 2 ? " · Better" : p.tier_rank === 3 ? " · Best" : ""}</div> : null}</td>
                  <td data-label="Category">{p.category}</td>
                  <td className="r num" data-label="Price">{money(p.unit_cents)}</td>
                  <td className="r num" data-label="Cost">{money(p.cost_cents)}</td>
                  <td className="r num" data-label="Margin">{p.unit_cents ? `${Math.round(((p.unit_cents - p.cost_cents) / p.unit_cents) * 100)}%` : "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {edit && <ItemForm item={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}
