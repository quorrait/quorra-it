import { Link } from "react-router-dom";
import { useData } from "../lib/app";
import { checklistBlockMessage } from "../lib/checklist";

/** The sentence the database raises, or null when this job can be completed, invoiced, and paid. */
export function useChecklistBlock(jobId: string | null | undefined): string | null {
  const { jobs, jobChecklists, checklistTemplates, checklistTemplateItems, checklistReady } = useData();
  if (!checklistReady || !jobId) return null;
  const job = jobs.find((j) => j.id === jobId) ?? null;
  const checklist = jobChecklists.find((c) => c.job_id === jobId) ?? null;
  const typeId = job?.job_type_id ?? null;
  const template = typeId ? checklistTemplates.find((t) => t.job_type_id === typeId) ?? null : null;
  const templateItemCount = template ? checklistTemplateItems.filter((i) => i.template_id === template.id).length : 0;
  return checklistBlockMessage({
    job: job ? { status: job.status, job_type_id: job.job_type_id ?? null } : null,
    checklist,
    template,
    templateItemCount,
  });
}

export default function ChecklistGate({ jobId }: { jobId: string }) {
  const message = useChecklistBlock(jobId);
  if (!message) return null;
  return (
    <div className="notice warn stack" style={{ gap: 8 }}>
      <div>{message}</div>
      <Link to={`/jobs/${jobId}/checklist`} className="btn sm primary">Open the checklist</Link>
    </div>
  );
}
