import { activeMember } from "./membership";

/** "Care Plan" becomes "Care Plan Member". A name that already ends in Member is left as it is. */
export function memberPlanLabel(planName: string | null | undefined): string {
  const name = (planName ?? "").trim();
  if (!name) return "Member";
  if (/members?$/i.test(name)) return name;
  return `${name} Member`;
}

export function memberBadgeText<M extends { customer_id: string; status: string; plan_id: string }>(
  customerId: string | null | undefined,
  memberships: readonly M[],
  plans: readonly { id: string; name: string }[],
): string | null {
  if (!customerId) return null;
  const member = activeMember(customerId, memberships);
  if (!member) return null;
  return memberPlanLabel(plans.find((p) => p.id === member.plan_id)?.name);
}

/** Keeps the original order inside each group. Members come first. */
export function membersFirst<T>(rows: readonly T[], isMember: (row: T) => boolean): T[] {
  const members: T[] = [];
  const rest: T[] = [];
  for (const row of rows) (isMember(row) ? members : rest).push(row);
  return [...members, ...rest];
}

/**
 * Unscheduled member visits are the ones to book first.
 * Scheduled visits stay in their existing order and are only highlighted.
 */
export function priorityWorkOrders<T>(rows: readonly T[], isMember: (row: T) => boolean, scheduled: (row: T) => boolean): T[] {
  const rank = (row: T) => {
    if (!scheduled(row) && isMember(row)) return 0;
    if (!scheduled(row)) return 1;
    return 2;
  };
  return rows.map((row, index) => ({ row, index, rank: rank(row) })).sort((a, b) => a.rank - b.rank || a.index - b.index).map((x) => x.row);
}
