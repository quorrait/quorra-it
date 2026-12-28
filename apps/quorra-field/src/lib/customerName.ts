/** Split a display name on the first space. A single word stays in first_name. */
export function splitCustomerName(name: string): { first_name: string; last_name: string } {
  const trimmed = String(name ?? "").trim().replace(/\s+/g, " ");
  if (!trimmed) return { first_name: "", last_name: "" };
  const gap = trimmed.indexOf(" ");
  if (gap < 0) return { first_name: trimmed, last_name: "" };
  return { first_name: trimmed.slice(0, gap), last_name: trimmed.slice(gap + 1).trim() };
}

/** Full name stored on customers.name for search, jobs, quotes, invoices, and exports. */
export function joinCustomerName(first: string, last: string): string {
  return `${String(first ?? "").trim()} ${String(last ?? "").trim()}`.trim().replace(/\s+/g, " ");
}

export function customerNameParts(c: { name?: string | null; first_name?: string | null; last_name?: string | null }): { first_name: string; last_name: string } {
  const first = String(c.first_name ?? "").trim();
  const last = String(c.last_name ?? "").trim();
  if (first || last) return { first_name: first, last_name: last };
  return splitCustomerName(c.name ?? "");
}

/** Fill name, first_name, and last_name so older saves that only send name still work. */
export function normalizeCustomerNames<T extends { name?: string | null; first_name?: string | null; last_name?: string | null }>(
  row: T,
): T & { name: string; first_name: string; last_name: string } {
  const first = String(row.first_name ?? "").trim();
  const last = String(row.last_name ?? "").trim();
  if (first || last) {
    const name = joinCustomerName(first, last);
    return { ...row, first_name: first, last_name: last, name: name || String(row.name ?? "").trim() };
  }
  const parts = splitCustomerName(row.name ?? "");
  return { ...row, ...parts, name: joinCustomerName(parts.first_name, parts.last_name) };
}
