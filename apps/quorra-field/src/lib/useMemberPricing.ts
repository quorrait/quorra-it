import { useEffect, useRef } from "react";
import type { Row } from "../components/LineItems";
import { useData } from "./app";
import { activeMember, priceRows, rulesForPlan } from "./membership";

/** Member rules for the customer on an estimate or invoice. Reprices price-book lines when the customer changes. */
export function useMemberPricing(customerId: string) {
  const { memberships, membershipRules, priceItems } = useData();
  const member = customerId && customerId !== "__new__" ? activeMember(customerId, memberships) : undefined;
  const rules = rulesForPlan(member?.plan_id, membershipRules);
  const ruleKey = rules.map((r) => `${r.kind}:${r.price_item_id ?? ""}:${r.category ?? ""}:${r.member_price_cents ?? ""}:${r.percent_off ?? ""}`).join("|");
  const books = useRef(priceItems);
  books.current = priceItems;
  const apply = (rows: Row[]) => priceRows(rows, rules, Boolean(member), books.current) as Row[];
  return { member: Boolean(member), apply, ruleKey };
}

/** Reprice the open lines when the customer or their rules change. Does not run on each keystroke. */
export function useReprice(customerId: string, ruleKey: string, member: boolean, apply: (rows: Row[]) => Row[], setRows: (fn: (rows: Row[]) => Row[]) => void) {
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    setRows((prev) => applyRef.current(prev));
  }, [customerId, ruleKey, member, setRows]);
}
