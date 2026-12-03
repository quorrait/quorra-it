/** Customer already in the app for this QuickBooks customer: stored id, then display name, then email. */
export function appCustomerMatch<T extends { id: string; name: string; email?: string | null; qbo_id?: string | null }>(
  mine: T[],
  qbo: { Id: string; DisplayName?: string | null; PrimaryEmailAddr?: { Address?: string | null } | null },
): T | null {
  const byId = mine.find((c) => c.qbo_id && c.qbo_id === qbo.Id);
  if (byId) return byId;
  const name = String(qbo.DisplayName ?? "").trim().toLowerCase();
  if (name) {
    const byName = mine.find((c) => c.name.trim().toLowerCase() === name);
    if (byName) return byName;
  }
  const email = String(qbo.PrimaryEmailAddr?.Address ?? "").trim().toLowerCase();
  if (email) {
    const byEmail = mine.find((c) => String(c.email ?? "").trim().toLowerCase() === email);
    if (byEmail) return byEmail;
  }
  return null;
}

/** QuickBooks customer to reuse. Email is checked after the stored id and the display name, and before a create. */
export function reuseQboCustomer(storedId: string | null | undefined, nameId: string | null | undefined, emailId: string | null | undefined): string | null {
  return storedId || nameId || emailId || null;
}
