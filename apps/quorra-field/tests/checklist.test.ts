import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CARE_PLAN_YEARLY_EXAMPLE,
  CHECKLIST_BLOCK_MESSAGE,
  CHOICE_RESULTS,
  CLOSEOUT_BLOCK_MESSAGE,
  checklistBlockMessage,
  checklistProgress,
  checklistProgressLabel,
  CARE_PLAN_BLOCK_MESSAGE,
  closeoutBlockMessage,
  closeoutQuestions,
  jobBuildsReport,
  REPORT_CARD_BLOCK_MESSAGE,
  closeoutEnabled,
  guidanceMessage,
  itemDone,
  itemGaps,
  resultAfterNumber,
  snapshotPlan,
} from "../src/lib/checklist.ts";
import { jobPhotoPath, JOB_PHOTO_BUCKET } from "../src/lib/jobPhoto.ts";
import { memberPlanLabel, membersFirst, priorityWorkOrders } from "../src/lib/memberPriority.ts";

const good = { kind: "choice" as const, result: "Checked - Good", note: "", number_value: null, attention_above: null };
const withNote = { ...good, result: "Checked - Good (with note)" };
const attention = { ...good, result: "Checked - Needs attention" };
const na = { ...good, result: "N/A - not accessible" };

test("choice items ask for a note or a reason, and needs attention also asks for a photo", () => {
  assert.deepEqual(CHOICE_RESULTS, [
    "Checked - Good",
    "Checked - Good (with note)",
    "Checked - Needs attention",
    "N/A - not accessible",
  ]);
  assert.equal(itemDone(good, 0), true);
  assert.deepEqual(itemGaps(withNote, 0), ["Add a note"]);
  assert.equal(itemDone({ ...withNote, note: "slow drip" }, 0), true);
  assert.deepEqual(itemGaps(attention, 0), ["Add a note", "Add a photo"]);
  assert.equal(itemDone({ ...attention, note: "leaking" }, 1), true);
  assert.deepEqual(itemGaps(na, 0), ["Add the reason"]);
  assert.equal(itemDone({ ...na, note: "behind the water heater" }, 0), true);
  assert.deepEqual(itemGaps({ ...good, result: null }, 0), ["Choose a result"]);
});

test("a number over the threshold becomes Needs attention, and guidance is only a message", () => {
  assert.equal(resultAfterNumber(81, 80, "Checked - Good"), "Checked - Needs attention");
  assert.equal(resultAfterNumber(80, 80, "Checked - Good"), "Checked - Good");
  assert.equal(resultAfterNumber("90", "80", "N/A - not accessible"), "N/A - not accessible");
  assert.equal(resultAfterNumber(null, 80, null), null);
  const pressure = { kind: "number" as const, result: "Checked - Needs attention", note: "", number_value: 90, attention_above: 80 };
  assert.deepEqual(itemGaps(pressure, 0), ["Add a note", "Add a photo"]);
  assert.equal(itemDone({ ...pressure, result: "Checked - Good", number_value: 60, note: "" }, 0), true);
  assert.equal(guidanceMessage(13, 12, "Visual safety check only - do not flush"), "Visual safety check only - do not flush");
  assert.equal(guidanceMessage(12, 12, "Visual safety check only - do not flush"), null);
  assert.equal(guidanceMessage(20, 12, "  "), null);
});

test("progress counts finished items only", () => {
  const progress = checklistProgress([{ done: true }, { done: false }, { done: true }]);
  assert.deepEqual(progress, { done: 2, total: 3 });
  assert.equal(checklistProgressLabel(7, 12), "7 of 12");
});

test("a required open checklist blocks complete, invoice, and payment", () => {
  const message = checklistBlockMessage({
    job: { status: "in_progress", job_type_id: "type" },
    checklist: { job_id: "job", required: true, status: "open", item_count: 10 },
    template: null,
    templateItemCount: 0,
  });
  assert.equal(message, CHECKLIST_BLOCK_MESSAGE);
  assert.equal(checklistBlockMessage({
    job: { status: "in_progress", job_type_id: "type" },
    checklist: { job_id: "job", required: true, status: "submitted", item_count: 10 },
    template: null,
    templateItemCount: 0,
  }), null);
  assert.equal(checklistBlockMessage({
    job: { status: "in_progress", job_type_id: "type" },
    checklist: { job_id: "job", required: false, status: "open", item_count: 10 },
    template: null,
    templateItemCount: 0,
  }), null);
  assert.equal(checklistBlockMessage({
    job: { status: "scheduled", job_type_id: "type" },
    checklist: null,
    template: { id: "tpl", job_type_id: "type", required: true },
    templateItemCount: 4,
  }), CHECKLIST_BLOCK_MESSAGE);
  assert.equal(checklistBlockMessage({
    job: { status: "completed", job_type_id: "type" },
    checklist: null,
    template: { id: "tpl", job_type_id: "type", required: true },
    templateItemCount: 4,
  }), null);
  assert.equal(checklistBlockMessage({
    job: { status: "scheduled", job_type_id: null },
    checklist: null,
    template: null,
    templateItemCount: 0,
  }), null);
});

test("closeout is on by default and required only when the business says so", () => {
  assert.equal(closeoutEnabled({}), true);
  assert.equal(closeoutEnabled({ visit_closeout_enabled: false }), false);
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: null, care_plan_offered: true }), REPORT_CARD_BLOCK_MESSAGE);
  assert.equal(closeoutBlockMessage({ visit_closeout_enabled: false, visit_closeout_required: true }, { report_card_left: null, care_plan_offered: null }), null);
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: true, care_plan_offered: false }), null);
  assert.equal(closeoutBlockMessage({}, { report_card_left: null, care_plan_offered: null }), null);
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: null, care_plan_offered: null }), CLOSEOUT_BLOCK_MESSAGE);
});

test("end-of-job questions follow the checklist and the membership", () => {
  assert.equal(jobBuildsReport({ checklist: null, templateItemCount: 0, hasReport: false }), false);
  assert.equal(jobBuildsReport({ checklist: { item_count: 4 }, templateItemCount: 0, hasReport: false }), true);
  assert.equal(jobBuildsReport({ checklist: null, templateItemCount: 2, hasReport: false }), true);
  assert.deepEqual(closeoutQuestions({ business: {}, buildsReport: true, activeMember: false }), { reportCard: true, carePlan: true });
  assert.deepEqual(closeoutQuestions({ business: {}, buildsReport: true, activeMember: true }), { reportCard: true, carePlan: false });
  assert.deepEqual(closeoutQuestions({ business: {}, buildsReport: false, activeMember: true }), { reportCard: false, carePlan: false });
  assert.deepEqual(closeoutQuestions({ business: {}, buildsReport: false, activeMember: false }), { reportCard: false, carePlan: true });
  assert.deepEqual(closeoutQuestions({ business: { visit_closeout_enabled: false }, buildsReport: true, activeMember: false }), { reportCard: false, carePlan: false });
  const memberVisit = { reportCard: true, carePlan: false };
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: null, care_plan_offered: null }, memberVisit), REPORT_CARD_BLOCK_MESSAGE);
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: true, care_plan_offered: null }, memberVisit), null);
  const offerOnly = { reportCard: false, carePlan: true };
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: null, care_plan_offered: null }, offerOnly), CARE_PLAN_BLOCK_MESSAGE);
  assert.equal(closeoutBlockMessage({ visit_closeout_required: true }, { report_card_left: null, care_plan_offered: null }, { reportCard: false, carePlan: false }), null);
  const sql = readFileSync(new URL("../supabase/migrations/0080_closeout_questions.sql", import.meta.url), "utf8");
  assert.match(sql, /job_closeout_block_reason/);
  assert.match(sql, /Answer Report Card left before completing this job/);
  assert.match(sql, /m.status = 'active'/);
  assert.doesNotMatch(sql, /insert into public\.jobs/i);
});

test("an untouched visit can pick up template edits, and a started one keeps its answers", () => {
  assert.equal(snapshotPlan({ jobStatus: "scheduled", templateId: "a", existing: null, refresh: false }), "create");
  assert.equal(snapshotPlan({ jobStatus: "completed", templateId: "a", existing: null, refresh: true }), "none");
  assert.equal(snapshotPlan({
    jobStatus: "in_progress", templateId: "b", refresh: true,
    existing: { templateId: "a", status: "open", dirty: false },
  }), "replace");
  assert.equal(snapshotPlan({
    jobStatus: "in_progress", templateId: "a", refresh: true,
    existing: { templateId: "a", status: "open", dirty: true },
  }), "keep");
  assert.equal(snapshotPlan({
    jobStatus: "in_progress", templateId: "a", refresh: false,
    existing: { templateId: "a", status: "open", dirty: false },
  }), "keep");
});

test("the plumbing example is a labeled starting template and is not seeded", () => {
  assert.equal(CARE_PLAN_YEARLY_EXAMPLE.name, "Care Plan - Yearly Visit");
  assert.match(CARE_PLAN_YEARLY_EXAMPLE.label, /Starting template/);
  assert.equal(CARE_PLAN_YEARLY_EXAMPLE.required, true);
  assert.deepEqual(CARE_PLAN_YEARLY_EXAMPLE.items.map((i) => i.label), [
    "Main shutoff valve",
    "Water pressure",
    "Water heater age",
    "Water heater condition / TPR valve",
    "Fixtures and faucets",
    "Toilets",
    "Visible supply lines",
    "Drains",
    "Hose bibs",
    "Sump or ejector pump if present",
  ]);
  const pressure = CARE_PLAN_YEARLY_EXAMPLE.items[1];
  const age = CARE_PLAN_YEARLY_EXAMPLE.items[2];
  assert.equal(pressure.kind, "number");
  assert.equal(pressure.unit, "PSI");
  assert.equal(pressure.attention_above, 80);
  assert.equal(age.unit, "years");
  assert.equal(age.guidance_above, 12);
  assert.equal(age.guidance_text, "Visual safety check only - do not flush");
  const sql = readFileSync(new URL("../supabase/migrations/0078_job_types_and_checklists.sql", import.meta.url), "utf8");
  assert.doesNotMatch(sql, /insert into public\.job_types/i);
  const cleanup = readFileSync(new URL("../supabase/migrations/0086_remove_unused_care_plan_job_type.sql", import.meta.url), "utf8");
  assert.match(cleanup, /care plan - yearly visit/);
  assert.match(cleanup, /visit_job_type_id/);
  assert.match(cleanup, /job_checklists/);
  assert.match(cleanup, /online_booking/);
  assert.doesNotMatch(cleanup, /insert into public\.job_types/i);
  const card = readFileSync(new URL("../src/components/JobTypesCard.tsx", import.meta.url), "utf8");
  assert.match(card, /Nothing is added until you tap Import/);
  assert.doesNotMatch(card, /useEffect/);
  assert.doesNotMatch(sql, /insert into public\.checklist_templates/i);
  assert.match(sql, /Finish the visit checklist before completing this job, creating an invoice, or taking payment\./);
  assert.match(sql, /'Checked - Good \(with note\)'/);
  assert.match(sql, /owner_id = \(select public\.account_id\(\)\)/);
  assert.match(sql, /bucket_id = 'job-photos'/);
  assert.match(sql, /public = false/);
  assert.match(sql, /visit_closeout_enabled boolean not null default true/);
  assert.match(sql, /Only an owner or manager can reopen a checklist/);
  const reportSql = readFileSync(new URL("../supabase/migrations/0082_checklist_reports.sql", import.meta.url), "utf8");
  assert.match(reportSql, /save_checklist_report/);
  assert.match(reportSql, /perform public.save_checklist_report\(c.id\)/);
  assert.match(reportSql, /c.owner_id/);
  assert.doesNotMatch(reportSql, /delete from public.job_reports/i);
  const locked = readFileSync(new URL("../supabase/migrations/0083_save_checklist_report_owner_check.sql", import.meta.url), "utf8");
  assert.match(locked, /set search_path = public/);
  assert.match(locked, /c\.owner_id is distinct from public\.account_id\(\)/);
  assert.match(locked, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(locked, /revoke all on function public\.save_checklist_report\(uuid\) from public, anon, authenticated/);
  assert.match(locked, /grant execute on function public\.save_checklist_report\(uuid\) to service_role/);
  assert.doesNotMatch(locked, /grant execute on function public\.save_checklist_report\(uuid\) to authenticated/);
});

test("checklist photos live in a private business folder", () => {
  assert.equal(JOB_PHOTO_BUCKET, "job-photos");
  assert.equal(
    jobPhotoPath("AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA", "BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB", "CCCCCCCC-CCCC-CCCC-CCCC-CCCCCCCCCCCC"),
    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/cccccccc-cccc-cccc-cccc-cccccccccccc.jpg",
  );
});

test("members are labeled with the plan name and unscheduled members sort first", () => {
  assert.equal(memberPlanLabel("Care Plan"), "Care Plan Member");
  assert.equal(memberPlanLabel("Care Plan Member"), "Care Plan Member");
  assert.equal(memberPlanLabel(""), "Member");
  assert.deepEqual(membersFirst(["a", "b", "c"], (row) => row === "b"), ["b", "a", "c"]);
  const rows = [
    { id: "scheduled", scheduled: true, member: false },
    { id: "open", scheduled: false, member: false },
    { id: "member-open", scheduled: false, member: true },
    { id: "member-scheduled", scheduled: true, member: true },
  ];
  assert.deepEqual(
    priorityWorkOrders(rows, (row) => row.member, (row) => row.scheduled).map((row) => row.id),
    ["member-open", "open", "scheduled", "member-scheduled"],
  );
});
