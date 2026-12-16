/**
 * Quo API 2026-03-30 POST /messages takes text only. MMS and file attachments are not accepted.
 * A PDF text therefore sends the customer's existing secure document link (quote view or invoice portal).
 */
export function quoPdfText(o: { kind: "quote" | "invoice" | "report"; title?: string; amount?: string; link: string }): string {
  const noun = o.kind === "invoice" ? "invoice" : o.kind === "report" ? "Report Card" : "quote";
  const title = (o.title ?? "").trim();
  const amount = (o.amount ?? "").trim();
  const what = [title ? `for ${title}` : "", amount ? `(${amount})` : ""].filter(Boolean).join(" ");
  return `Your ${noun}${what ? ` ${what}` : ""}: ${o.link}`;
}

/** A real customer link. Sample preview pages are not sent as if they were the document. */
export function customerDocLink(link?: string | null): string | null {
  const v = (link ?? "").trim();
  if (!v || /(?:^|[?&])demo=1(?:&|$)/.test(v)) return null;
  return v;
}
