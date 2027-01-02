import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addressZipMismatch,
  arrivalWindowMinutes,
  decodeBookingBase64,
  formatWindowLabel,
  isStreetAddress,
  normalizeAllowedZips,
  normalizeScreeningAnswers,
  normalizeZip,
  presentSlots,
  screeningStop,
  sniffUploadType,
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
  assert.match(sql, /can_see_job_id/);
  assert.match(create, /sniffUploadType\(file\.bytes\)/);
  assert.match(create, /decodeBookingBase64/);
  assert.match(create, /413/);
  assert.match(js, /rememberDetails\(\)/);
  assert.match(js, /role="alert"/);
  assert.match(js, /aria-pressed/);
  assert.match(create, /notifyAccount/);
  assert.doesNotMatch(create, /sendSms/);
  assert.doesNotMatch(create, /sendEmail/);
  assert.match(create, /screening_stopped/);
  assert.match(create, /out_of_area/);
  assert.match(view, /job_type_id/);
  assert.match(view, /has_zip_gate/);
  assert.match(page, /Book a visit/);
  assert.match(page, /What can we help with\?|svc-radio/);
  assert.match(js, /What can we help with\?/);
  assert.match(js, /Pick one to see open times\./);
  assert.match(js, /formatDuration/);
  assert.match(js, /C&C Plumbing Pros/);
  assert.match(js, /9162957155/);
  assert.match(js, /simple=1|simpleDemo/);
  assert.match(js, /JSON\.stringify\(body\)/);
  assert.doesNotMatch(js, /Add a photo or written quote/);
  assert.doesNotMatch(js, /state\.files/);
  assert.doesNotMatch(js, /fileAllowed/);
  assert.doesNotMatch(js, /FormData/);
  assert.doesNotMatch(page, /\.attach|\.chips|\.chip/);
  assert.doesNotMatch(js, /\balert\(/);
  assert.doesNotMatch(js, /\bconfirm\(/);
  assert.doesNotMatch(js, /\bprompt\(/);
  assert.equal(srcAvail, edgeAvail);
  assert.equal(
    srcRules.replace("supabase/functions/_shared/bookingRules.ts", "src/lib/bookingRules.ts"),
    edgeRules,
  );
});

test("magic-byte sniffing rejects files that do not match an allowed signature", () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
  const fakePdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x31, 0x2e]);
  const text = Uint8Array.from([0x68, 0x65, 0x6c, 0x6c, 0x6f]);
  assert.equal(sniffUploadType(jpeg), "image/jpeg");
  assert.equal(sniffUploadType(png), "image/png");
  assert.equal(sniffUploadType(pdf), "application/pdf");
  assert.equal(sniffUploadType(fakePdf), "");
  assert.equal(sniffUploadType(text), "");
});

test("a ZIP inside the street address must match the allowlist", () => {
  assert.equal(isStreetAddress("93401"), false);
  assert.equal(isStreetAddress("123 Main St"), true);
  assert.equal(addressZipMismatch("123 Main St, 90210", ["93401", "93405"]), true);
  assert.equal(addressZipMismatch("123 Main St, 93401", ["93401", "93405"]), false);
  assert.equal(addressZipMismatch("123 Main St", ["93401"]), false);
});

test("malformed base64 is rejected instead of throwing a server error", () => {
  assert.throws(() => decodeBookingBase64("%%%not-base64%%%"), /Malformed file data/);
  assert.throws(() => decodeBookingBase64(""), /Malformed file data/);
  const ok = decodeBookingBase64("JVBERi0=");
  assert.equal(ok[0], 0x25);
});

test("screening answers are deduped by id and normalized before stop checks", () => {
  const questions = [
    { id: "leak", question: "Is water actively leaking?", stop_on: "yes" as const, stop_message: "Call now." },
  ];
  const stored = normalizeScreeningAnswers(questions, [
    { id: "leak", question: "old", answer: "YES" },
    { id: "leak", question: "Is water actively leaking?", answer: "No" },
  ]);
  assert.deepEqual(stored, [{ id: "leak", question: "Is water actively leaking?", answer: "no" }]);
  assert.equal(screeningStop(questions, stored).stopped, false);
  const stopped = screeningStop(questions, [
    { id: "leak", answer: "no" },
    { id: "leak", answer: "YES" },
  ]);
  assert.equal(stopped.stopped, true);
});

test("booking wizard formats visit length as hours instead of raw minutes", () => {
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  const start = js.indexOf("function formatDuration(minutes)");
  const end = js.indexOf("function steps()");
  assert.ok(start >= 0 && end > start, "book.js should define formatDuration");
  const formatDuration = new Function(`${js.slice(start, end)}; return formatDuration;`)() as (minutes: number) => string;
  assert.equal(formatDuration(240), "4 hrs");
  assert.equal(formatDuration(120), "2 hrs");
  assert.equal(formatDuration(90), "1.5 hrs");
  assert.equal(formatDuration(60), "1 hr");
  assert.equal(formatDuration(45), "45 min");
  assert.doesNotMatch(js, /mins \+ " min"/);
  assert.doesNotMatch(js, /240 min|120 min/);
});

test("booking wizard keeps heading focus, errors, stale slots, and service radios in step", () => {
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  assert.match(js, /function maybeFocusHeading\(/);
  assert.match(js, /if \(key === lastView\) return false;/);
  assert.match(js, /function clearError\(/);
  assert.match(js, /clearError\(\);\n    if \(state\.stop\)/);
  assert.match(js, /clearError\(\);\n    var list = steps\(\);/);
  assert.match(js, /function renderTimeLoading\(/);
  assert.match(js, /Loading open times/);
  assert.match(js, /if \(state\.slotsStale\) state\.slots = \[\];\n    render\(\);/);
  assert.match(js, /role="radiogroup" aria-labelledby="step-title"/);
  assert.match(js, /role="radio"/);
  assert.match(js, /aria-checked="/);
  assert.doesNotMatch(js, /class="svc[\s\S]{0,80}aria-pressed/);
});

test("public booking header wires the contractor logo, monogram, and brand.js", () => {
  const page = readFileSync(new URL("../public/book.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  const brand = readFileSync(new URL("../public/brand.js", import.meta.url), "utf8");
  assert.match(page, /id="brand-plate"/);
  assert.match(page, /id="brand-logo"/);
  assert.match(page, /id="brand-mono"/);
  assert.match(page, /class="brand-bar"/);
  assert.match(page, /src="brand\.js"/);
  assert.match(page, /max-height:\s*40px/);
  assert.match(page, /max-width:\s*150px/);
  assert.match(page, /object-fit:\s*contain/);
  assert.match(brand, /getElementById\("brand-plate"\)/);
  assert.match(brand, /getElementById\("brand-logo"\)/);
  assert.match(brand, /getElementById\("brand-mono"\)/);
  assert.match(brand, /window\.applyContractorBrand/);
  assert.match(brand, /logoEl\.onerror/);
  assert.match(brand, /hidePlate\(\)/);
  assert.match(brand, /showMono\(\)/);
  assert.match(page, /\.back \{ margin-left: 14px; margin-right: 14px; \}/);
  assert.match(js, /window\.applyContractorBrand/);
  assert.match(js, /previewWordmark\("C&C Plumbing Pros", "#c2410c"\)/);
  assert.doesNotMatch(js, /brand-logo/);
  assert.doesNotMatch(js, /brand-plate/);
  assert.doesNotMatch(js, /brand-mono/);
});

test("demo booking opens the full ZIP flow unless simple=1", () => {
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  assert.match(js, /q\.get\("simple"\) === "1"/);
  assert.match(js, /has_zip_gate: !simpleDemo/);
  assert.match(js, /\["95678", "95648", "95661", "95662", "95608", "95610"\]/);
  assert.match(js, /Do you own the home\?/);
  assert.match(js, /Is water leaking right now\?/);
  assert.match(js, /Find a leak/);
  assert.match(js, /Fix a leak/);
  assert.match(js, /Water service line estimate/);
  assert.match(js, /Water heater estimate/);
  assert.match(js, /Toilet, faucet, or shower valve/);
  assert.match(js, /Backflow test/);
  assert.match(js, /Second opinion \/ Something else/);
});

test("arrival windows align to the earliest open slot when business hours are closed", () => {
  const closedSunday = hours.days.map((d, i) => i === 0 ? { open: false, start: "08:00", end: "17:00" } : d);
  const presented = presentSlots({
    starts: [
      "2026-12-20T18:00:00.000Z", // Sunday 10:00 AM PT
      "2026-12-20T18:30:00.000Z",
      "2026-12-20T20:00:00.000Z", // Sunday 12:00 PM PT
    ],
    tz: TZ,
    jobMinutes: 120,
    arrivalWindowMinutes: 120,
    days: closedSunday,
  });
  assert.equal(presented.length, 2);
  assert.equal(presented[0].label, "10:00 AM – 12:00 PM");
  assert.equal(presented[1].label, "12:00 – 2:00 PM");
});
