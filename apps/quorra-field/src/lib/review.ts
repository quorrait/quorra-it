import type { Business, Customer } from "./types";

/** Words for "Ask for a review". Null until a Google or Yelp link is saved. */
export function reviewBody(business: Business, customer: Customer): string | null {
  const g = (business.review_url ?? "").trim(), y = (business.yelp_url ?? "").trim();
  if (!g && !y) return null;
  const first = customer.name.split(" ")[0] || "there";
  return `Hi ${first}, thanks for choosing ${business.name || "us"}. If you were happy with the work, would you leave us a quick review? It really helps a small business: ${g && y ? `Google ${g} or Yelp ${y}` : g || y}`;
}

/** Opens the phone's Messages (or email on a computer). The text path is the phone number; Quo is chosen in the screen that calls this. */
export function reviewRequest(business: Business, customer: Customer, channel: "text" | "email"): string | null {
  const body = reviewBody(business, customer);
  if (!body) return null;
  const first = customer.name.split(" ")[0] || "there";
  if (channel === "text") return `sms:${customer.phone}?&body=${encodeURIComponent(body)}`;
  return `mailto:${customer.email}?subject=${encodeURIComponent(`How did we do, ${first}?`)}&body=${encodeURIComponent(body)}`;
}
