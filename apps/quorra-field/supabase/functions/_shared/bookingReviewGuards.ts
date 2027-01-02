// Review-role, state, and delivery guards. No Deno imports, so tests can run this file.

export function resolveActorRole(
  userId: string,
  ownerId: string,
  membership: { team_member_id?: string | null } | null | undefined,
  role: string | null | undefined,
): string | null {
  if (userId && ownerId && userId === ownerId) return "Owner";
  if (!membership?.team_member_id) return null;
  const value = String(role ?? "").trim();
  if (value === "Owner" || value === "Manager" || value === "Office" || value === "Technician" || value === "Sales") return value;
  return null;
}

export function canReviewRole(role: string | null | undefined): boolean {
  return role === "Owner" || role === "Manager" || role === "Office";
}

export function approveBlock(job: { booking_review_status?: string | null; status?: string | null }): string | null {
  if (job.booking_review_status !== "pending" || job.status !== "scheduled") {
    return "This booking is not waiting for review.";
  }
  return null;
}

export function declineBlock(job: { booking_review_status?: string | null; status?: string | null }): string | null {
  const review = job.booking_review_status;
  if ((review !== "pending" && review !== "approved") || job.status !== "scheduled") {
    return "This booking cannot be declined.";
  }
  return null;
}

export function validCustomerEmail(value: unknown): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value ?? "").trim());
}

export function deliveryPrecheck(o: {
  delivery: "none" | "email" | "quo" | "legacy";
  email?: string | null;
  phone?: string | null;
  quoAllowed?: boolean;
  quoConnected?: boolean;
}): string | null {
  if (o.delivery === "none" || o.delivery === "legacy") return null;
  if (o.delivery === "email") {
    if (!validCustomerEmail(o.email)) return "This customer has no email address.";
    return null;
  }
  if (!o.quoAllowed) return "Texting from Quo is on the Enterprise plan. Connect Quo under Integrations after you upgrade.";
  if (!o.quoConnected) return "Quo is not connected. Connect it under Integrations, or send email instead.";
  if (!String(o.phone ?? "").trim()) return "This customer has no phone number.";
  return null;
}
