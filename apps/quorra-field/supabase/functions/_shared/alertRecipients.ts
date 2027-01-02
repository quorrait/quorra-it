// Who gets a booking or website-lead alert. No Deno or network imports, so the app tests can run this file.

export interface AlertTeamMember {
  id: string;
  name?: string | null;
  email?: string | null;
  active?: boolean | null;
  account_owner?: boolean | null;
}

export interface AlertAccountMember {
  user_id?: string | null;
  team_member_id?: string | null;
}

export interface AlertBusinessFallback {
  notify_email?: string | null;
  email?: string | null;
}

export interface ResolvedAlertTargets {
  /** True when selected active members replaced the default notify path. */
  selected: boolean;
  emails: string[];
  userIds: string[];
}

const emailKey = (value: string) => value.trim().toLowerCase();

function uniqueEmails(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const email = String(raw ?? "").trim();
    if (!email || !email.includes("@")) continue;
    const key = emailKey(email);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(email);
  }
  return out;
}

function uniqueIds(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const id = String(raw ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Active team members named in alert_member_ids. Empty or unset means "use the old notify path". */
export function selectedAlertMembers(alertMemberIds: unknown, team: AlertTeamMember[]): AlertTeamMember[] {
  if (!Array.isArray(alertMemberIds) || alertMemberIds.length === 0) return [];
  const wanted = new Set(alertMemberIds.map((id) => String(id ?? "").trim()).filter(Boolean));
  if (!wanted.size) return [];
  return team.filter((member) => wanted.has(member.id) && member.active !== false);
}

/**
 * Map selected team rows to emails and login ids.
 * Owner uses team_members.account_owner (the owner login is the business owner_id).
 * Teammates use account_members.team_member_id.
 */
export function resolveSelectedAlertTargets(o: {
  ownerId: string;
  members: AlertTeamMember[];
  accountMembers: AlertAccountMember[];
}): { emails: string[]; userIds: string[] } {
  const emails = uniqueEmails(o.members.map((m) => m.email));
  const userIds: string[] = [];
  for (const member of o.members) {
    if (member.account_owner) {
      userIds.push(o.ownerId);
      continue;
    }
    const login = o.accountMembers.find((row) => row.team_member_id === member.id);
    if (login?.user_id) userIds.push(login.user_id);
  }
  return { emails, userIds: uniqueIds(userIds) };
}

/** Default path: one notify_email (or business email) and every login on the account. */
export function resolveFallbackAlertTargets(o: {
  ownerId: string;
  business: AlertBusinessFallback;
  accountMembers: AlertAccountMember[];
}): { emails: string[]; userIds: string[] } {
  const to = String(o.business.notify_email || o.business.email || "").trim();
  return {
    emails: uniqueEmails(to ? [to] : []),
    userIds: uniqueIds([o.ownerId, ...o.accountMembers.map((row) => row.user_id)]),
  };
}

export function resolveAlertTargets(o: {
  ownerId: string;
  alertMemberIds: unknown;
  team: AlertTeamMember[];
  accountMembers: AlertAccountMember[];
  business: AlertBusinessFallback;
}): ResolvedAlertTargets {
  const selected = selectedAlertMembers(o.alertMemberIds, o.team);
  if (selected.length) {
    const resolved = resolveSelectedAlertTargets({ ownerId: o.ownerId, members: selected, accountMembers: o.accountMembers });
    if (!resolved.emails.length) {
      resolved.emails = resolveFallbackAlertTargets({ ownerId: o.ownerId, business: o.business, accountMembers: o.accountMembers }).emails;
    }
    return { selected: true, ...resolved };
  }
  return { selected: false, ...resolveFallbackAlertTargets({ ownerId: o.ownerId, business: o.business, accountMembers: o.accountMembers }) };
}
