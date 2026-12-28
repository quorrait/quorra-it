// Writes one job to the connected Google calendar. Signed-in team only.
import { accountOwner, admin, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { assertTechnicianJob } from "../_shared/jobAccess.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  const b = await req.json().catch(() => null);
  const jobId = typeof b?.job_id === "string" ? b.job_id : "";
  if (!jobId) throw new HttpError(400, "Missing job");
  const { data: job } = await admin().from("jobs").select("id,assigned_to").eq("id", jobId).eq("owner_id", owner).maybeSingle();
  if (!job) throw new HttpError(404, "Job not found");
  await assertTechnicianJob(user, owner, job);
  const action = b?.action === "delete" ? "delete" : "upsert";
  await syncJobToGoogle(owner, jobId, action);
  return json({ ok: true });
});
