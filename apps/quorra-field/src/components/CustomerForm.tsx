import { errMsg } from "../lib/errors";
import { useState } from "react";
import { useData } from "../lib/app";
import { Field, Sheet, useToast } from "./ui";
import type { Customer } from "../lib/types";
import { customerNameParts, joinCustomerName } from "../lib/customerName";
import { takeQuoContactWarning } from "../lib/quoSync";

export default function CustomerForm({ customer, onClose, onSaved }: { customer?: Customer; onClose(): void; onSaved?(c: Customer): void }) {
  const { store, refresh } = useData();
  const toast = useToast();
  const parts = customerNameParts(customer ?? { name: "" });
  const [f, setF] = useState({
    first_name: parts.first_name,
    last_name: parts.last_name,
    phone: customer?.phone ?? "",
    email: customer?.email ?? "",
    address: customer?.address ?? "",
    notes: customer?.notes ?? "",
    flag: customer?.flag ?? "",
    flag_note: customer?.flag_note ?? "",
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v });

  async function save() {
    const name = joinCustomerName(f.first_name, f.last_name);
    if (!name) return toast("Add a first or last name");
    if (f.flag && !f.flag_note.trim()) return toast("Add a note about what the problem was");
    setBusy(true);
    try {
      const saved = await store.saveCustomer({
        id: customer?.id,
        ...customer,
        ...f,
        first_name: f.first_name.trim(),
        last_name: f.last_name.trim(),
        name,
        flag: f.flag as "" | "caution" | "blocked",
        flag_note: f.flag ? f.flag_note.trim() : "",
      });
      await refresh();
      const warning = takeQuoContactWarning();
      toast(warning ? `${customer ? "Customer updated" : "Customer added"}. ${warning}` : customer ? "Customer updated" : "Customer added");
      onSaved?.(saved);
      onClose();
    } catch (e) {
      toast(errMsg(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={customer ? "Edit customer" : "New customer"} onClose={onClose}>
      <div className="stack">
        <div className="grid2 stack-sm">
          <Field label="First name"><input className="input" value={f.first_name} onChange={(e) => set("first_name", e.target.value)} autoComplete="given-name" /></Field>
          <Field label="Last name"><input className="input" value={f.last_name} onChange={(e) => set("last_name", e.target.value)} autoComplete="family-name" /></Field>
        </div>
        <div className="grid2 stack-sm">
          <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
          <Field label="Email"><input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} /></Field>
        </div>
        <Field label="Address"><input className="input" value={f.address} onChange={(e) => set("address", e.target.value)} /></Field>
        <Field label="Notes"><textarea className="textarea" value={f.notes} onChange={(e) => set("notes", e.target.value)} /></Field>
        <div className="opt-group">
          <h4>Flag this customer</h4>
          <Field label="Status">
            <select className="select" value={f.flag} onChange={(e) => set("flag", e.target.value)}>
              <option value="">No flag</option>
              <option value="caution">Caution (be careful)</option>
              <option value="blocked">Do not serve (blacklisted)</option>
            </select>
          </Field>
          {f.flag && <Field label="What was the problem? (required)"><textarea className="textarea" rows={3} value={f.flag_note} onChange={(e) => set("flag_note", e.target.value)} placeholder="Example: Bounced a check for invoice #1042 and was rude to the tech." /></Field>}
        </div>
        <button className="btn primary block" onClick={save} disabled={busy}>{busy ? "Saving..." : "Save"}</button>
      </div>
    </Sheet>
  );
}
