// Keep this sentence identical to CHECKLIST_BLOCK_MESSAGE in src/lib/checklist.ts.
import { HttpError } from "./util.ts";

export const CHECKLIST_BLOCK_MESSAGE =
  "Finish the visit checklist before completing this job, creating an invoice, or taking payment.";

type QueryError = { code?: string; message?: string } | null;
// The service-role client. Kept loose so a limit() read and a maybeSingle() read both fit.
// deno-lint-ignore no-explicit-any
type Db = { from: (table: string) => any };

function missingTable(error: QueryError): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  const message = error.message ?? "";
  return code === "42P01" || code === "PGRST205" || /schema cache|does not exist|Could not find the table|job_type_id/i.test(message);
}

/**
 * Same rule as job_checklist_block_reason() in migration 0078.
 * A missing table means the migration is not applied yet, so payment is not blocked.
 * Any other read failure stops the charge.
 */
export async function assertChecklistClear(db: Db, jobId: string | null | undefined): Promise<void> {
  if (!jobId) return;
  const list = await db.from("job_checklists").select("required,status,item_count").eq("job_id", jobId).maybeSingle();
  if (list.error) {
    if (missingTable(list.error)) return;
    console.error("checklist gate", list.error);
    throw new HttpError(503, "Could not check the visit checklist. Try again.");
  }
  const row = list.data;
  if (row) {
    const required = row.required === true;
    const open = row.status !== "submitted";
    const count = Number(row.item_count ?? 0);
    if (required && open && count > 0) throw new HttpError(409, CHECKLIST_BLOCK_MESSAGE);
    return;
  }
  const job = await db.from("jobs").select("status,job_type_id").eq("id", jobId).maybeSingle();
  if (job.error) {
    if (missingTable(job.error)) return;
    console.error("checklist gate", job.error);
    throw new HttpError(503, "Could not check the visit checklist. Try again.");
  }
  const status = typeof job.data?.status === "string" ? job.data.status : "";
  const typeId = typeof job.data?.job_type_id === "string" ? job.data.job_type_id : "";
  if (!typeId || status === "completed" || status === "canceled") return;
  const tpl = await db.from("checklist_templates").select("id,required").eq("job_type_id", typeId).maybeSingle();
  if (tpl.error) {
    if (missingTable(tpl.error)) return;
    console.error("checklist gate", tpl.error);
    throw new HttpError(503, "Could not check the visit checklist. Try again.");
  }
  if (tpl.data?.required !== true || typeof tpl.data.id !== "string") return;
  const items = await db.from("checklist_template_items").select("id").eq("template_id", tpl.data.id).limit(1);
  if (items.error) {
    if (missingTable(items.error)) return;
    console.error("checklist gate", items.error);
    throw new HttpError(503, "Could not check the visit checklist. Try again.");
  }
  if (Array.isArray(items.data) && items.data.length > 0) throw new HttpError(409, CHECKLIST_BLOCK_MESSAGE);
}
