import type { LineItem } from "../lib/types";
import { money } from "../lib/money";
import { MEMBER_SAVINGS_LABEL, memberSavingsAmount, memberSavingsCents, memberWasCents } from "../lib/membership";

type SavingsItem = Parameters<typeof memberSavingsCents>[0][number];

/** Green negative line. The figure is already included in the line prices. */
export function MemberSavingsLine({ items }: { items: readonly SavingsItem[] }) {
  const saved = memberSavingsCents(items);
  if (saved <= 0) return null;
  return (
    <div className="t" style={{ display: "flex", justifyContent: "space-between", color: "var(--good)" }}>
      <span>{MEMBER_SAVINGS_LABEL}</span>
      <span className="num">{memberSavingsAmount(saved)}</span>
    </div>
  );
}

/** Member label, with the regular unit price struck through. */
export function MemberPriceNote({ li }: { li: Pick<LineItem, "unit_cents" | "member_label" | "list_unit_cents"> }) {
  if (!li.member_label) return null;
  const was = memberWasCents(li);
  return (
    <>
      {li.member_label}
      {was != null && <> · was <s>{money(was)}</s></>}
    </>
  );
}
