import { admin, HttpError } from "./util.ts";

/** Service-role job reads bypass RLS. A technician may only touch jobs assigned to them. */
export async function assertTechnicianJob(
  user: { id: string },
  ownerId: string,
  job: { assigned_to?: string | null },
): Promise<void> {
  if (user.id === ownerId) return;
  const db = admin();
  const { data: mem, error } = await db.from("account_members").select("team_member_id").eq("user_id", user.id).maybeSingle();
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  if (!mem?.team_member_id) return;
  const { data: tm, error: roleErr } = await db.from("team_members").select("role,name").eq("id", mem.team_member_id).maybeSingle();
  if (roleErr) { console.error(roleErr); throw new HttpError(500, "Server error"); }
  if (tm?.role !== "Technician") return;
  if (String(job.assigned_to ?? "").trim() !== String(tm.name ?? "").trim()) {
    throw new HttpError(404, "Job not found");
  }
}
