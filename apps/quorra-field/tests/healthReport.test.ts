import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CARE_PLAN_REPORT_TITLE,
  SCORE_METHOD,
  buildSnapshot,
  compareItems,
  nextSteps,
  reportSummary,
  reportTitle,
  scoreChecklist,
} from "../src/lib/healthReport.ts";
import { CARE_PLAN_YEARLY_EXAMPLE } from "../src/lib/checklist.ts";
import { membershipYearStart, minimumTermEndsAt, minimumTermMessage, minimumTermStillOpen } from "../supabase/functions/_shared/membershipVisit.ts";
import { renewalTerms } from "../src/lib/membership.ts";

test("the score counts good as pass, needs attention as fail, and leaves N/A out", () => {
  const score = scoreChecklist([
    { result: "Checked - Good" },
    { result: "Checked - Good (with note)" },
    { result: "Checked - Needs attention" },
    { result: "N/A - not accessible" },
    { result: null },
  ]);
  assert.equal(score.method, SCORE_METHOD);
  assert.equal(score.pass, 2);
  assert.equal(score.fail, 1);
  assert.equal(score.skipped, 2);
  assert.equal(score.answered, 3);
  assert.equal(score.percent, 67);
  assert.match(reportSummary(score), /67%/);
  assert.equal(scoreChecklist([{ result: "N/A - not accessible" }]).percent, null);
});

test("a later report keeps last year's result beside a changed item", () => {
  const items = [
    { label: "Water pressure", section: "Water supply", kind: "number" as const, unit: "PSI", result: "Checked - Needs attention", number_value: 90, note: "High", photo_paths: [] },
    { label: "Main shutoff valve", section: "Water supply", kind: "choice" as const, unit: "", result: "Checked - Good", number_value: null, note: "", photo_paths: [] },
  ];
  const snap = buildSnapshot({
    title: CARE_PLAN_REPORT_TITLE,
    scoredAt: "2026-12-16T18:00:00.000Z",
    items,
    prior: {
      score_percent: 100,
      created_at: "2025-12-16T18:00:00.000Z",
      items: [
        { label: "Water pressure", section: "Water supply", result: "Checked - Good" },
        { label: "Main shutoff valve", section: "Water supply", result: "Checked - Good" },
      ],
    },
  });
  assert.equal(snap.prior?.score_percent, 100);
  assert.equal(snap.items[0].changed, true);
  assert.equal(snap.items[0].prior_result, "Checked - Good");
  assert.equal(snap.items[1].changed, false);
  assert.equal(nextSteps(snap.items)[0].label, "Water pressure");
  assert.equal(compareItems(items, []).every((item) => item.prior_result == null), true);
});

test("the Care Plan starter report has the whole-home title", () => {
  assert.equal(CARE_PLAN_YEARLY_EXAMPLE.reportTitle, CARE_PLAN_REPORT_TITLE);
  assert.equal(reportTitle(CARE_PLAN_YEARLY_EXAMPLE.reportTitle, CARE_PLAN_YEARLY_EXAMPLE.name), CARE_PLAN_REPORT_TITLE);
  assert.equal(reportTitle("", "Water heater"), "Water heater");
  assert.equal(reportTitle("", ""), "Report Card");
  const sql = readFileSync(new URL("../supabase/migrations/0079_health_reports_and_visits.sql", import.meta.url), "utf8");
  assert.match(sql, /create table public.job_reports/);
  assert.match(sql, /unique \(membership_id, year_start\)/);
  assert.match(sql, /minimum_term_ends_at/);
  assert.match(sql, /visit_job_type_id/);
  assert.match(sql, /bucket_id = 'job-reports'/);
  assert.doesNotMatch(sql, /insert into public.job_reports/i);
});

test("a membership year starts on the anniversary, and a minimum term blocks early cancel", () => {
  const created = "2024-03-15T12:00:00.000Z";
  assert.equal(membershipYearStart(created, new Date("2026-03-14T12:00:00.000Z")), "2025-03-15");
  assert.equal(membershipYearStart(created, new Date("2026-03-15T12:00:00.000Z")), "2026-03-15");
  const ends = minimumTermEndsAt("2026-01-31T00:00:00.000Z", 1);
  assert.equal(ends?.slice(0, 10), "2026-02-28");
  assert.equal(minimumTermStillOpen(ends, new Date("2026-02-01T00:00:00.000Z")), true);
  assert.equal(minimumTermStillOpen(ends, new Date("2026-03-01T00:00:00.000Z")), false);
  assert.match(minimumTermMessage(ends ?? "", 12), /12-month minimum term/);
  assert.match(minimumTermMessage(ends ?? "", 12), /February 28, 2026/);
  const monthly = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", minimumMonths: 12 });
  assert.match(monthly, /minimum term of 12 months/);
  assert.match(monthly, /month to month/);
  const yearly = renewalTerms({ planName: "Care Plan", priceCents: 15900, interval: "year" });
  assert.match(yearly, /cancel online anytime/);
  assert.doesNotMatch(yearly, /minimum term/);
});
