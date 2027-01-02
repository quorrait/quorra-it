import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildOnlineBookingSave,
  clampVisitMinutes,
  formatZipList,
  jobTypeBookingFields,
  nextOfferedServiceIds,
  parseArrivalWindow,
  parseDailyLimitInput,
  parseZipList,
  sanitizeScreeningQuestions,
  timezoneSaveError,
  validTimeZone,
  zipLimitError,
} from "../src/lib/bookingEditor.ts";
import { dailyLimitValue } from "../src/lib/bookingRules.ts";
import type { OnlineBooking } from "../src/lib/types.ts";

const hours = {
  days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, start: "08:00", end: "17:00" })),
  job_minutes: 120,
  buffer_minutes: 30,
  notice_hours: 24,
  max_days: 30,
  tz: "America/Los_Angeles",
};

test("ZIP parsing keeps unique 5-digit codes from commas or spaces", () => {
  assert.deepEqual(parseZipList("95678, 95648 95678, 9566, abc, 95661-1234"), ["95678", "95648", "95661"]);
  assert.equal(formatZipList(["95678", "95678", "12"]), "95678");
  assert.equal(zipLimitError(true, "nope"), "Add at least one 5-digit ZIP code, or turn off the ZIP limit.");
  assert.equal(zipLimitError(false, ""), null);
});

test("screening questions drop blanks, fill stop_on, and keep call-us messages", () => {
  const cleaned = sanitizeScreeningQuestions([
    { id: "own", question: "  Do you own the home?  ", stop_on: "no", stop_message: "  Please call us.  " },
    { id: "", question: "Is water leaking right now?", stop_on: "yes", stop_message: "Call now." },
    { id: "skip", question: "   ", stop_on: "yes" },
    { question: "Any pets?", stop_on: "maybe" },
    null,
  ]);
  assert.equal(cleaned.length, 3);
  assert.deepEqual(cleaned[0], { id: "own", question: "Do you own the home?", stop_on: "no", stop_message: "Please call us." });
  assert.equal(cleaned[1].question, "Is water leaking right now?");
  assert.equal(cleaned[1].stop_on, "yes");
  assert.ok(cleaned[1].id);
  assert.equal(cleaned[2].question, "Any pets?");
  assert.equal(cleaned[2].stop_on, null);
});

test("saving online booking keeps every stored field and writes the new wizard keys", () => {
  const saved: OnlineBooking & { legacy_note?: string } = {
    enabled: false,
    job_type_ids: ["old"],
    member_ids: ["m1"],
    hours: { ...hours, buffer_minutes: 15 },
    allowed_zips: ["11111"],
    out_of_area_message: "old",
    screening_questions: [{ id: "q1", question: "Old?", stop_on: null }],
    next_working_day_only: false,
    arrival_window_minutes: 0,
    daily_limit: 4,
    legacy_note: "keep-me",
  };
  const next = buildOnlineBookingSave(saved, {
    enabled: true,
    job_type_ids: ["svc1"],
    member_ids: ["m2"],
    hours: { ...hours, buffer_minutes: 45 },
    limitZips: true,
    zipText: "95678, 95648, 95678",
    out_of_area_message: "  Call the office.  ",
    screening_questions: [
      { id: "leak", question: "Is water leaking right now?", stop_on: "yes", stop_message: "Call now if water is leaking." },
      { id: "blank", question: "  ", stop_on: null },
    ],
    next_working_day_only: true,
    arrival_window_minutes: 120,
    daily_limit: "3",
  });
  assert.equal(next.enabled, true);
  assert.deepEqual(next.job_type_ids, ["svc1"]);
  assert.deepEqual(next.member_ids, ["m2"]);
  assert.equal(next.hours?.buffer_minutes, 45);
  assert.deepEqual(next.allowed_zips, ["95678", "95648"]);
  assert.equal(next.out_of_area_message, "Call the office.");
  assert.deepEqual(next.screening_questions, [{ id: "leak", question: "Is water leaking right now?", stop_on: "yes", stop_message: "Call now if water is leaking." }]);
  assert.equal(next.next_working_day_only, true);
  assert.equal(next.arrival_window_minutes, 120);
  assert.equal(next.daily_limit, 3);
  assert.equal((next as OnlineBooking & { legacy_note?: string }).legacy_note, "keep-me");
});

test("daily limit and arrival window parsing treat blanks as unlimited or exact times", () => {
  assert.equal(parseDailyLimitInput(""), null);
  assert.equal(parseDailyLimitInput("  "), null);
  assert.equal(parseDailyLimitInput("8"), 8);
  assert.equal(parseDailyLimitInput("0"), null);
  assert.equal(dailyLimitValue("0"), null);
  assert.equal(dailyLimitValue(0), null);
  assert.equal(dailyLimitValue(-2), null);
  assert.equal(parseArrivalWindow(""), 0);
  assert.equal(parseArrivalWindow(0), 0);
  assert.equal(parseArrivalWindow(60), 60);
  assert.equal(parseArrivalWindow(120), 120);
  assert.equal(parseArrivalWindow(240), 240);
  const unlimited = buildOnlineBookingSave({}, {
    enabled: true,
    job_type_ids: [],
    member_ids: [],
    hours,
    limitZips: false,
    zipText: "95678",
    out_of_area_message: "",
    screening_questions: [],
    next_working_day_only: false,
    arrival_window_minutes: 0,
    daily_limit: "",
  });
  assert.equal(unlimited.daily_limit, null);
  assert.deepEqual(unlimited.allowed_zips, []);
  assert.equal(unlimited.arrival_window_minutes, 0);
});

test("JobTypesCard keeps booking duration, price pill, and upfront note on save", () => {
  const src = readFileSync(new URL("../src/components/JobTypesCard.tsx", import.meta.url), "utf8");
  assert.match(src, /duration_minutes: type\?\.duration_minutes \?\? null/);
  assert.match(src, /booking_price_label: type\?\.booking_price_label \?\? null/);
  assert.match(src, /booking_description: type\?\.booking_description \?\? null/);
});

test("invalid time zones are rejected and visit length clamps only after typing", () => {
  assert.equal(validTimeZone("America/Los_Angeles"), true);
  assert.equal(validTimeZone("Pacific"), false);
  assert.equal(timezoneSaveError("Pacific"), "Pick a valid time zone, such as America/Los_Angeles.");
  assert.equal(clampVisitMinutes("90"), 90);
  assert.equal(clampVisitMinutes("9"), 15);
  assert.equal(clampVisitMinutes("800"), 720);
});

test("unchecking the last offered service is blocked", () => {
  const blocked = nextOfferedServiceIds(["a", "b"], ["a"], "a");
  assert.equal(blocked.blocked, true);
  assert.deepEqual(blocked.ids, ["a"]);
  const kept = nextOfferedServiceIds(["a", "b"], [], "a");
  assert.equal(kept.blocked, false);
  assert.deepEqual(kept.ids, ["b"]);
});

test("booking save leaves business hours alone until the editor hours change", () => {
  const untouched = buildOnlineBookingSave({ enabled: true }, {
    enabled: true,
    job_type_ids: [],
    member_ids: [],
    hours,
    limitZips: false,
    zipText: "",
    out_of_area_message: "",
    screening_questions: [],
    next_working_day_only: false,
    arrival_window_minutes: 0,
    daily_limit: "",
  });
  assert.equal(untouched.hours, undefined);
  const cleared = buildOnlineBookingSave({ hours }, {
    enabled: true,
    job_type_ids: [],
    member_ids: [],
    hours,
    limitZips: false,
    zipText: "",
    out_of_area_message: "",
    screening_questions: [],
    next_working_day_only: false,
    arrival_window_minutes: 0,
    daily_limit: "",
    clearHoursOverride: true,
  });
  assert.equal(cleared.hours, null);
});

test("booking editor saves only changed job-type booking fields", () => {
  const fields = jobTypeBookingFields({ duration_minutes: 90, booking_price_label: " $75 toward repair ", booking_description: "  Leak visit  " });
  assert.deepEqual(fields, { duration_minutes: 90, booking_price_label: "$75 toward repair", booking_description: "Leak visit" });
  const src = readFileSync(new URL("../src/components/OnlineBookingCard.tsx", import.meta.url), "utf8");
  assert.match(src, /store\.saveRow\("job_types", \{ id: t\.id, \.\.\.fields \}/);
  assert.doesNotMatch(src, /checklistReady/);
  assert.match(src, /preview=1&pv=/);
  assert.match(src, /aria-pressed=\{memberIds\.includes\(m\.id\)\}/);
  assert.match(src, /Remove question \$\{index \+ 1\}/);
});

test("preview mode loads live booking data and does not submit a booking", () => {
  const js = readFileSync(new URL("../public/book.js", import.meta.url), "utf8");
  assert.match(js, /var preview = String\(q\.get\("preview"\) \|\| ""\)\.trim\(\) !== ""/);
  assert.match(js, /if \(preview && key\) demo = false/);
  assert.match(js, /Preview mode — test bookings won't save/);
  assert.match(js, /if \(demo \|\| preview\)/);
  const submit = js.slice(js.indexOf("function submit()"), js.indexOf("function render("));
  assert.match(submit, /if \(demo \|\| preview\)/);
  assert.ok(submit.indexOf("if (demo || preview)") < submit.indexOf("/book-create"));
});
