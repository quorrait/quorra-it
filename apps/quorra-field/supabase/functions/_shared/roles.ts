/** The account owner, or a team login whose role is Owner or Manager. */
export function isOwnerOrManager(userId: string, ownerId: string, role: string | null | undefined): boolean {
  if (userId !== "" && userId === ownerId) return true;
  return role === "Owner" || role === "Manager";
}
