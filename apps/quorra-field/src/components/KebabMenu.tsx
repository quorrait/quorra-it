import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui";

export interface KebabItem { label: string; onClick(): void; danger?: boolean; heading?: string }

/** A three-dot menu that opens inside the app (no browser pop-up). */
export default function KebabMenu({ items, label = "More actions" }: { items: KebabItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div className="kebab-wrap" ref={ref} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="kebab" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{Icon.more}</button>
      {open && (
        <div className="kebab-menu" role="menu">
          {items.map((it, i) => it.heading
            ? <div key={i} className="sep">{it.heading}</div>
            : <button key={i} type="button" role="menuitem" className={it.danger ? "danger" : ""} onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>)}
        </div>
      )}
    </div>
  );
}
