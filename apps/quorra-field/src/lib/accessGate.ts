import type { Role } from "./types";

export type GuardDecision = "wait" | "allow" | "redirect";

/** True once a guarded screen can trust the member's role.
 * Live account owners are known as soon as membership lookup finishes.
 * Staff wait until the directory is in, so a custom access list is not ignored.
 * Offline and demo have no membership lookup; they wait for the local directory.
 */
export function accessReady(input: {
  live: boolean;
  membershipSettled: boolean;
  directorySettled: boolean;
  isStaff: boolean;
}): boolean {
  if (!input.live) return input.directorySettled;
  if (!input.membershipSettled) return false;
  if (!input.isStaff) return true;
  return input.directorySettled;
}

/** Restricted screens stay on a loading state until the role is known.
 * They must not render just because the rest of the app is still loading.
 */
export function guardDecision(roleReady: boolean, allowed: boolean): GuardDecision {
  if (!roleReady) return "wait";
  return allowed ? "allow" : "redirect";
}

/** Sidebar and tab entries. Hidden until both the role and the shell data are ready. */
export function showNavItem(input: {
  roleReady: boolean;
  loading: boolean;
  locked: boolean;
  managerOnly?: boolean;
  isManager?: boolean;
  feature?: string | null;
  allowed?: boolean;
}): boolean {
  if (!input.roleReady || input.loading) return false;
  if (input.locked) return input.feature === "billing";
  if (input.managerOnly) return Boolean(input.isManager);
  return !input.feature || Boolean(input.allowed);
}

/** Role label. The default Owner role is not shown before membership has settled. */
export function sidebarRoleLine(roleReady: boolean, role: Role | string, email: string): string {
  if (!roleReady) return email;
  return email ? `${role} · ${email}` : role;
}
