import { CHOICE_RESULTS, type ChoiceResult } from "./checklist";

/**
 * Score method v1: pass divided by answered, as a percentage.
 *
 * Pass:  Checked - Good, Checked - Good (with note)
 * Fail:  Checked - Needs attention
 * Skip:  N/A - not accessible, and any item with no result
 *
 * score = round(pass / answered * 100). Null when nothing was answered.
 * Change scoreChecklist() when the contractor confirms a different method.
 */
export const SCORE_METHOD = "pass_over_answered_v1" as const;

const PASS = new Set<string>(["Checked - Good", "Checked - Good (with note)"]);
const FAIL = new Set<string>(["Checked - Needs attention"]);
const SKIP = new Set<string>(["N/A - not accessible"]);

export interface ScoredItem {
  label: string;
  section: string;
  kind: "choice" | "number";
  unit: string;
  result: string | null;
  number_value: number | null;
  note: string;
  photo_paths: string[];
}

export interface ScoreTotals {
  method: typeof SCORE_METHOD;
  pass: number;
  fail: number;
  skipped: number;
  answered: number;
  /** Null when answered is 0. Otherwise 0-100. */
  percent: number | null;
}

export function scoreItem(result: string | null): "pass" | "fail" | "skip" {
  if (!result || SKIP.has(result) || !CHOICE_RESULTS.includes(result as ChoiceResult)) return "skip";
  if (PASS.has(result)) return "pass";
  if (FAIL.has(result)) return "fail";
  return "skip";
}

export function scoreChecklist(items: readonly { result: string | null }[]): ScoreTotals {
  let pass = 0;
  let fail = 0;
  let skipped = 0;
  for (const item of items) {
    const mark = scoreItem(item.result);
    if (mark === "pass") pass += 1;
    else if (mark === "fail") fail += 1;
    else skipped += 1;
  }
  const answered = pass + fail;
  const percent = answered === 0 ? null : Math.round((pass / answered) * 100);
  return { method: SCORE_METHOD, pass, fail, skipped, answered, percent };
}

export function reportSummary(score: ScoreTotals): string {
  if (score.answered === 0) return "Nothing was scored. Not-accessible items are left out of the score.";
  const passed = score.pass === 1 ? "1 passed" : `${score.pass} passed`;
  const failed = score.fail === 1 ? "1 needs attention" : `${score.fail} need attention`;
  const na = score.skipped ? `, ${score.skipped} not included` : "";
  return `${score.answered} scored item${score.answered === 1 ? "" : "s"}: ${passed}, ${failed}${na}. Score ${score.percent}%.`;
}

export interface PriorItem {
  label: string;
  section: string;
  result: string | null;
}

export interface ComparedItem extends ScoredItem {
  prior_result: string | null;
  changed: boolean;
}

export function itemKey(section: string, label: string): string {
  return `${section.trim().toLowerCase()}|${label.trim().toLowerCase()}`;
}

/** Match this year to last year by section and label. A different result is highlighted. */
export function compareItems(items: readonly ScoredItem[], prior: readonly PriorItem[]): ComparedItem[] {
  const old = new Map(prior.map((item) => [itemKey(item.section, item.label), item.result]));
  return items.map((item) => {
    const priorResult = old.has(itemKey(item.section, item.label)) ? old.get(itemKey(item.section, item.label)) ?? null : null;
    const changed = priorResult != null && item.result != null && priorResult !== item.result;
    return { ...item, prior_result: priorResult, changed };
  });
}

export function nextSteps(items: readonly { label: string; result: string | null; note: string }[]): { label: string; note: string }[] {
  return items
    .filter((item) => item.result === "Checked - Needs attention")
    .map((item) => ({ label: item.label, note: item.note.trim() }));
}

export const CARE_PLAN_REPORT_TITLE = "Whole-Home Plumbing Health Report";

/** Blank template title falls back to the checklist name. The Care Plan starter sets the long title itself. */
export function reportTitle(templateTitle: string | null | undefined, templateName: string): string {
  const titled = (templateTitle ?? "").trim();
  if (titled) return titled;
  const name = templateName.trim();
  return name || "Visit report";
}

export interface ReportSnapshot {
  version: 1;
  method: typeof SCORE_METHOD;
  title: string;
  scored_at: string;
  score: ScoreTotals;
  summary: string;
  prior: { score_percent: number | null; created_at: string } | null;
  items: ComparedItem[];
  next_steps: { label: string; note: string }[];
}

export function buildSnapshot(input: {
  title: string;
  scoredAt: string;
  items: ScoredItem[];
  prior: { score_percent: number | null; created_at: string; items: PriorItem[] } | null;
}): ReportSnapshot {
  const compared = compareItems(input.items, input.prior?.items ?? []);
  const score = scoreChecklist(compared);
  return {
    version: 1,
    method: SCORE_METHOD,
    title: input.title,
    scored_at: input.scoredAt,
    score,
    summary: reportSummary(score),
    prior: input.prior ? { score_percent: input.prior.score_percent, created_at: input.prior.created_at } : null,
    items: compared,
    next_steps: nextSteps(compared),
  };
}
