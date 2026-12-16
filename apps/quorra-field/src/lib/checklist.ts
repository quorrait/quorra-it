/** Visit checklist rules. The database migration enforces the same answers and the same gate. */

export const CHECKLIST_BLOCK_MESSAGE =
  "Finish the visit checklist before completing this job, creating an invoice, or taking payment.";

export const CHOICE_RESULTS = [
  "Checked - Good",
  "Checked - Good (with note)",
  "Checked - Needs attention",
  "N/A - not accessible",
] as const;

export type ChoiceResult = (typeof CHOICE_RESULTS)[number];

export const CHECKLIST_BLOCK_CODE = "checklist_required";

export interface ChecklistAnswer {
  kind: "choice" | "number";
  result: string | null;
  note: string;
  number_value: number | string | null;
  attention_above: number | string | null;
  guidance_above?: number | string | null;
  guidance_text?: string | null;
}

export interface ChecklistGateRow {
  job_id: string;
  required: boolean;
  status: string;
  item_count: number;
}

export interface ChecklistGateTemplate {
  id: string;
  job_type_id: string;
  required: boolean;
}

export function asNumber(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return Number.isFinite(n) ? n : null;
}

/** A measured value over the threshold is Needs attention. N/A is left alone. Equal to the threshold is not over it. */
export function resultAfterNumber(
  value: number | string | null | undefined,
  attentionAbove: number | string | null | undefined,
  current: string | null,
): string | null {
  const n = asNumber(value);
  const limit = asNumber(attentionAbove);
  if (n == null || limit == null) return current;
  if (current === "N/A - not accessible") return current;
  if (n > limit) return "Checked - Needs attention";
  return current;
}

/** Guidance is a message only. It does not change the result. */
export function guidanceMessage(
  value: number | string | null | undefined,
  guidanceAbove: number | string | null | undefined,
  text: string | null | undefined,
): string | null {
  const n = asNumber(value);
  const limit = asNumber(guidanceAbove);
  const msg = (text ?? "").trim();
  if (n == null || limit == null || !msg) return null;
  return n > limit ? msg : null;
}

/** What is still missing before this item counts as done. */
export function itemGaps(item: ChecklistAnswer, photoCount: number): string[] {
  const gaps: string[] = [];
  const result = item.result;
  if (!result || !CHOICE_RESULTS.includes(result as ChoiceResult)) {
    return ["Choose a result"];
  }
  if (item.kind === "number" && result !== "N/A - not accessible" && asNumber(item.number_value) == null) {
    gaps.push("Enter the number");
  }
  const note = (item.note ?? "").trim();
  if (!note && (result === "Checked - Good (with note)" || result === "Checked - Needs attention" || result === "N/A - not accessible")) {
    gaps.push(result === "N/A - not accessible" ? "Add the reason" : "Add a note");
  }
  if (result === "Checked - Needs attention" && photoCount < 1) gaps.push("Add a photo");
  return gaps;
}

export function itemDone(item: ChecklistAnswer, photoCount: number): boolean {
  return itemGaps(item, photoCount).length === 0;
}

export function checklistProgress(items: readonly { done: boolean }[]): { done: number; total: number } {
  return { done: items.filter((i) => i.done).length, total: items.length };
}

export function checklistProgressLabel(done: number, total: number): string {
  return `${done} of ${total}`;
}

/**
 * While a required checklist still has items and is not submitted, the job cannot be
 * completed, invoiced, or paid. A checklist with nothing to fill in does not block.
 * A job that is already completed, and has no checklist row, is left alone.
 */
export function checklistBlockMessage(input: {
  job: { status: string; job_type_id?: string | null } | null;
  checklist: ChecklistGateRow | null;
  template: ChecklistGateTemplate | null;
  templateItemCount: number;
}): string | null {
  const row = input.checklist;
  if (row) {
    if (row.required && row.status !== "submitted" && row.item_count > 0) return CHECKLIST_BLOCK_MESSAGE;
    return null;
  }
  const job = input.job;
  if (!job || job.status === "completed" || job.status === "canceled" || !job.job_type_id) return null;
  if (input.template?.required && input.template.job_type_id === job.job_type_id && input.templateItemCount > 0) {
    return CHECKLIST_BLOCK_MESSAGE;
  }
  return null;
}

export function closeoutEnabled(business: { visit_closeout_enabled?: boolean | null }): boolean {
  return business.visit_closeout_enabled !== false;
}

export function closeoutRequired(business: { visit_closeout_enabled?: boolean | null; visit_closeout_required?: boolean | null }): boolean {
  return closeoutEnabled(business) && business.visit_closeout_required === true;
}

export const CLOSEOUT_BLOCK_MESSAGE = "Answer Report Card left and Care Plan offered before completing this job.";
export const REPORT_CARD_BLOCK_MESSAGE = "Answer Report Card left before completing this job.";
export const CARE_PLAN_BLOCK_MESSAGE = "Answer Care Plan offered before completing this job.";

/** Which end-of-job questions this job should ask. Neither means skip the prompt. */
export interface CloseoutAsk {
  reportCard: boolean;
  carePlan: boolean;
}

/**
 * A checklist builds a Report Card when it has items, or when one was already saved.
 * The Care Plan yearly visit is that kind of checklist. A job type with no checklist items is not.
 */
export function jobBuildsReport(input: {
  checklist: { item_count: number } | null;
  templateItemCount: number;
  hasReport: boolean;
}): boolean {
  if (input.hasReport) return true;
  if ((input.checklist?.item_count ?? 0) > 0) return true;
  return input.templateItemCount > 0;
}

/** Report Card left only for a report checklist. Care Plan offered only for someone who is not an active member. */
export function closeoutQuestions(input: {
  business: { visit_closeout_enabled?: boolean | null };
  buildsReport: boolean;
  activeMember: boolean;
}): CloseoutAsk {
  if (!closeoutEnabled(input.business)) return { reportCard: false, carePlan: false };
  return { reportCard: input.buildsReport, carePlan: !input.activeMember };
}

export function closeoutBlockMessage(
  business: { visit_closeout_enabled?: boolean | null; visit_closeout_required?: boolean | null },
  answers: { report_card_left?: boolean | null; care_plan_offered?: boolean | null },
  ask: CloseoutAsk = { reportCard: true, carePlan: true },
): string | null {
  if (!closeoutRequired(business)) return null;
  const missingCard = ask.reportCard && answers.report_card_left == null;
  const missingPlan = ask.carePlan && answers.care_plan_offered == null;
  if (missingCard && missingPlan) return CLOSEOUT_BLOCK_MESSAGE;
  if (missingCard) return REPORT_CARD_BLOCK_MESSAGE;
  if (missingPlan) return CARE_PLAN_BLOCK_MESSAGE;
  return null;
}

export type SnapshotPlan = "keep" | "replace" | "create" | "none";

/** Whether opening a job, or editing its type, should copy the template again. */
export function snapshotPlan(input: {
  jobStatus: string;
  templateId: string | null;
  existing: { templateId: string | null; status: string; dirty: boolean } | null;
  refresh: boolean;
}): SnapshotPlan {
  const doneJob = input.jobStatus === "completed" || input.jobStatus === "canceled";
  if (doneJob) return input.existing ? "keep" : "none";
  if (!input.templateId) return input.existing ? "keep" : "none";
  if (!input.existing) return "create";
  if (input.existing.status === "submitted" || input.existing.dirty) return "keep";
  if (input.existing.templateId === input.templateId && !input.refresh) return "keep";
  return "replace";
}

export interface ExampleChecklistItem {
  section: string;
  label: string;
  kind: "choice" | "number";
  unit: string;
  attention_above: number | null;
  guidance_above: number | null;
  guidance_text: string;
  sort_order: number;
}

/** A starting plumbing visit. Not inserted for any account until someone taps Import. */
export const CARE_PLAN_YEARLY_EXAMPLE = {
  name: "Care Plan - Yearly Visit",
  reportTitle: "Whole-Home Plumbing Health Report",
  required: true,
  label: "Starting template. Edit it to match how your team works.",
  items: [
    { section: "Water supply", label: "Main shutoff valve", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 0 },
    { section: "Water supply", label: "Water pressure", kind: "number", unit: "PSI", attention_above: 80, guidance_above: null, guidance_text: "", sort_order: 1 },
    { section: "Water heater", label: "Water heater age", kind: "number", unit: "years", attention_above: null, guidance_above: 12, guidance_text: "Visual safety check only - do not flush", sort_order: 2 },
    { section: "Water heater", label: "Water heater condition / TPR valve", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 3 },
    { section: "Fixtures", label: "Fixtures and faucets", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 4 },
    { section: "Fixtures", label: "Toilets", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 5 },
    { section: "Fixtures", label: "Visible supply lines", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 6 },
    { section: "Drains", label: "Drains", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 7 },
    { section: "Outside", label: "Hose bibs", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 8 },
    { section: "Pumps", label: "Sump or ejector pump if present", kind: "choice", unit: "", attention_above: null, guidance_above: null, guidance_text: "", sort_order: 9 },
  ] as ExampleChecklistItem[],
};
