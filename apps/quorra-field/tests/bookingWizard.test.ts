import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  arrivalWindowMinutes,
  formatWindowLabel,
  normalizeAllowedZips,
  normalizeZip,
  presentSlots,
  screeningStop,
  zipIsAllowed,
} from "../src/lib/bookingRules.ts";
import { listOpenSlots, type BookableTech } from "../src/lib/techAvailability.ts";

const TZ = "America/Los_Angeles";
const hours = {
  days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, start: "08:00", end: "17:00" })),
  job_minutes: 120,
  buffer_minutes: 0,
  notice_hours: 24,
  max_days: 3,
  tz: TZ,
};
const matt: BookableTech = { id: "1", name: "Matt", role: "Owner", active: true, bookable: true };

test("ZIP allowlist normalizes ZIP+4 and rejects unknown codes", () => {
  assert.equal(normalizeZip("93401-1234"), "93401");
  assert.deepEqual(normalizeAllowedZips(["93401", "93401-9999", "abc", "12", "93405"]), ["93401", "93405"]);
  assert.equal(zipIsAllowed("93401", ["93401", "93405"]), true);
  assert.equal(zipIsAllowed("90210", ["93401"]), false);
  assert.equal(zipIsAllowed("93401", []), true);
});

test("screening hard-stop matches stop_on and returns the stop message", () => {
  const questions = [
    { id: "leak", question: "Is water actively leaking?", stop_on: "yes" as const, stop_message: "Call now if water is leaking." },
    { id: "own", question: "Are you the homeowner?", stop_on: null },
  ];
  const stopped = screeningStop(questions, [{ id: "leak", question: questions[0].question, answer: "yes" }]);
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.message, "Call now if water is leaking.");
  const ok = screeningStop(questions, [
    { id: "leak", answer: "no" },
    { id: "own", answer: "yes" },
  ]);
  assert.equal(ok.stopped, false);
});

test("next_working_day_only never offers today and keeps next-morning slots late in the afternoon", () => {
  // Monday 4:00 PM PT. A 24-hour notice would hide Tuesday 8:00 AM, but next-working-day booking must keep it.
  const now = Date.parse("2026-12-22T00:00:00.000Z");
  const open = listOpenSlots({
    hours,
    techs: [matt],
    jobs: [],
    now,
    jobMinutes: 120,
    nextWorkingDayOnly: true,
  });
  const todayMorning = "2026-12-21T16:00:00.000Z"; // Monday 8:00 AM PT
  const todayAfternoon = "2026-12-21T22:00:00.000Z"; // Monday 2:00 PM PT
  const nextMorning = "2026-12-22T16:00:00.000Z"; // Tuesday 8:00 AM PT
  assert.equal(open.slots.includes(todayMorning), false);
  assert.equal(open.slots.includes(todayAfternoon), false);
  assert.equal(open.slots.some((iso) => iso.startsWith("2026-12-21")), false);
  assert.ok(open.slots.includes(nextMorning));
});

test("per-service duration_minutes changes which slots fit before close", () => {
  const now = Date.parse("2026-12-21T08:00:00.000Z"); // Monday midnight PT
  const shortHours = { ...hours, notice_hours: 0, max_days: 1, days: hours.days.map((d, i) => i === 1 ? { open: true, start: "08:00", end: "10:00" } : { ...d, open: false }) };
  const onMonday = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) === "2026-12-21";
  const twoHour = listOpenSlots({ hours: shortHours, techs: [matt], jobs: [], now, jobMinutes: 120 }).slots.filter(onMonday);
  const oneHour = listOpenSlots({ hours: shortHours, techs: [matt], jobs: [], now, jobMinutes: 60 });
  assert.deepEqual(twoHour, ["2026-12-21T16:00:00.000Z"]);
  assert.ok(oneHour.slots.includes("2026-12-21T16:00:00.000Z"));
  assert.ok(oneHour.slots.includes("2026-12-21T16:30:00.000Z"));
  assert.ok(oneHour.slots.includes("2026-12-21T17:00:00.000Z"));
  assert.equal(oneHour.job_minutes, 60);
});

test("arrival windows group open starts and format a clean label", () => {
  assert.equal(arrivalWindowMinutes(120), 120);
  assert.equal(arrivalWindowMinutes(0), 0);
  const start = Date.parse("2026-12-22T16:00:00.000Z"); // 8:00 AM PT
  const end = Date.parse("2026-12-22T18:00:00.000Z"); // 10:00 AM PT
  assert.equal(formatWindowLabel(start, end, TZ), "8:00 – 10:00 AM");
  const noon = Date.parse("2026-12-22T20:00:00.000Z");
  assert.equal(formatWindowLabel(end, noon, TZ), "10:00 AM – 12:00 PM");
  const presented = presentSlots({
    starts: [
      "2026-12-22T16:00:00.000Z",
      "2026-12-22T16:30:00.000Z",
      "2026-12-22T18:00:00.000Z",
    ],
    tz: TZ,
    jobMinutes: 120,
    arrivalWindowMinutes: 120,
    days: hours.days,
  });
  assert.equal(presented.length, 2);
  assert.equal(presented[0].label, "8:00 – 10:00 AM");
  assert.equal(presented[0].start, "2026-12-22T16:00:00.000Z");
  assert.equal(presented[1].label, "10:00 AM – 12:00 PM");
});

test("daily_limit hides a day once online bookings reach the cap", () => {
  const now = Date.parse("2026-12-21T08:00:00.000Z");
  const open = listOpenSlots({
    hours: { ...hours, notice_hours: 0, max_days: 1 },
    techs: [matt],
    jobs: [],
    now,
    jobMinutes: 120,
    dailyLimit: 2,
    onlineBookedByDay: { "2026-12-21": 2, "2026-12-22": 1 },
  });
  assert.equal(open.slots.some((iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) === "2026-12-21"), false);
  assert.ok(open.slots.some((iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ }) === "2026-12-22"));
});

test("booking wizard migration, silent customer submit, and shared helpers stay aligned", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0090_public_booking_wizard.sql", import.meta.url), "utf8");
  const create = readFileSync(new URL("../supabase/functions/book-create/index.ts", import.meta.url), "utf8");
  const view = readFileSync(new URL("../supabase/functions/book-view/index.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/book.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  const srcAvail = readFileSync(new URL("../src/lib/techAvailability.ts", import.meta.url), "utf8");
  const edgeAvail = readFileSync(new URL("../supabase/functions/_shared/techAvailability.ts", import.meta.url), "utf8");
  const srcRules = readFileSync(new URL("../src/lib/bookingRules.ts", import.meta.url), "utf8");
  const edgeRules = readFileSync(new URL("../supabase/functions/_shared/bookingRules.ts", import.meta.url), "utf8");
  assert.match(sql, /duration_minutes/);
  assert.match(sql, /booking-uploads/);
  assert.match(sql, /p_duration_minutes integer default null/);
  assert.match(sql, /daily_limit_reached/);
  assert.match(sql, /safe_uuid/);
  assert.match(create, /notifyAccount/);
  assert.doesNotMatch(create, /sendSms/);
  assert.doesNotMatch(create, /sendEmail/);
  assert.match(create, /screening_stopped/);
  assert.match(create, /out_of_area/);
  assert.match(view, /job_type_id/);
  assert.match(view, /has_zip_gate/);
  assert.match(page, /Book a visit/);
  assert.doesNotMatch(js, /\balert\(/);
  assert.doesNotMatch(js, /\bconfirm\(/);
  assert.doesNotMatch(js, /\bprompt\(/);
  assert.equal(srcAvail, edgeAvail);
  assert.equal(
    srcRules.replace("supabase/functions/_shared/bookingRules.ts", "src/lib/bookingRules.ts"),
    edgeRules,
  );
});
