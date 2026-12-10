import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { draftsToSlots, formatOffer, nextDraft, offerLabels, slotNote, validateDrafts, type OfferDraft } from "../src/lib/offerSlots.ts";
import { futureOfferedSlots, matchingSlot, readOfferedSlots } from "../supabase/functions/_shared/offerSlots.ts";

const TZ = "America/Los_Angeles";
const TUE_8 = "2026-12-15T16:00:00.000Z";
const TUE_10 = "2026-12-15T18:00:00.000Z";
const WED_1 = "2026-12-16T21:00:00.000Z";
const WED_3 = "2026-12-16T23:00:00.000Z";

test("offered times format in the business time zone", () => {
  assert.equal(formatOffer(TUE_8, TUE_10, TZ), "Tue, Dec 15, 8–10am");
  assert.equal(formatOffer(WED_1, WED_3, TZ), "Wed, Dec 16, 1–3pm");
  assert.equal(formatOffer("2026-12-15T19:00:00.000Z", "2026-12-15T21:00:00.000Z", TZ), "Tue, Dec 15, 11am–1pm");
  assert.equal(formatOffer("2026-12-15T16:30:00.000Z", "2026-12-15T18:30:00.000Z", TZ), "Tue, Dec 15, 8:30–10:30am");
  assert.equal(slotNote(["Tue, Dec 15, 8–10am"]), "\n\nPick a time:\n• Tue, Dec 15, 8–10am");
});

test("a new offer defaults to the next open business-hours window", () => {
  // Thursday Dec 10, 2026 05:26 UTC is Wednesday evening in Los Angeles, after 5pm.
  const now = Date.parse("2026-12-10T05:26:00.000Z");
  const first = nextDraft(undefined, 0, [], now);
  assert.deepEqual(first, { date: "2026-12-10", start: "08:00", end: "10:00" });
  const second = nextDraft({ days: undefined, job_minutes: 120, tz: TZ }, 180, [first], now);
  assert.equal(second.date, "2026-12-10");
  assert.equal(second.start, "10:00");
  assert.equal(second.end, "13:00");
  const stored = { days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d === 2, start: "09:00", end: "12:00" })), tz: TZ, job_minutes: 60 };
  const tuesday = nextDraft(stored, 0, [], now);
  assert.equal(tuesday.date, "2026-12-15");
  assert.equal(tuesday.start, "09:00");
  assert.equal(tuesday.end, "10:00");
});

test("offered times are optional, capped, and cannot be in the past", () => {
  const now = Date.parse("2026-12-10T16:00:00.000Z");
  assert.equal(validateDrafts([], TZ, now), "");
  const ok: OfferDraft = { date: "2026-12-15", start: "08:00", end: "10:00" };
  assert.equal(validateDrafts([ok], TZ, now), "");
  assert.deepEqual(draftsToSlots([ok], TZ), [{ start: TUE_8, end: TUE_10 }]);
  assert.equal(validateDrafts([ok, ok], TZ, now), "Those two windows are the same.");
  assert.equal(validateDrafts([{ date: "2026-12-15", start: "10:00", end: "08:00" }], TZ, now), "The end time has to be after the start.");
  assert.equal(validateDrafts([{ date: "2026-12-09", start: "08:00", end: "10:00" }], TZ, now), "That time is already in the past.");
  assert.equal(validateDrafts(Array.from({ length: 6 }, () => ({ ...ok, start: "08:00", end: "10:00" }))), "Offer up to 5 times.");
  const slots = draftsToSlots([ok, { date: "2026-12-16", start: "13:00", end: "15:00" }], TZ);
  assert.deepEqual(offerLabels(slots, TZ), ["Tue, Dec 15, 8–10am", "Wed, Dec 16, 1–3pm"]);
});

test("the server drops past windows and only matches an exact offer", () => {
  const raw = [
    { start: TUE_8, end: TUE_10 },
    { start: "2026-12-01T16:00:00.000Z", end: "2026-12-01T18:00:00.000Z" },
    { start: "nope", end: TUE_10 },
    { start: WED_1, end: WED_3 },
  ];
  const now = Date.parse("2026-12-10T16:00:00.000Z");
  const read = readOfferedSlots(raw);
  assert.equal(read.length, 3);
  assert.deepEqual(futureOfferedSlots(read, now).map((s) => s.start), [TUE_8, WED_1]);
  assert.ok(matchingSlot(read, Date.parse(TUE_8), Date.parse(TUE_10)));
  assert.equal(matchingSlot(read, Date.parse(TUE_8), Date.parse(WED_3)), null);
  assert.equal(readOfferedSlots({ start: TUE_8 }).length, 0);
});

test("quote approval uses offered times and still lets a quote with no times pick any day", () => {
  const view = readFileSync(new URL("../supabase/functions/quote-view/index.ts", import.meta.url), "utf8");
  const respond = readFileSync(new URL("../supabase/functions/quote-respond/index.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/quote.js", import.meta.url), "utf8");
  const send = readFileSync(new URL("../supabase/functions/send-document/index.ts", import.meta.url), "utf8");
  const sheet = readFileSync(new URL("../src/components/SendSheet.tsx", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../supabase/migrations/0073_estimate_offered_slots.sql", import.meta.url), "utf8");
  assert.match(view, /offered_slots/);
  assert.match(view, /times_offered/);
  assert.match(view, /featureOn\(est\.owner_id, "booking"\)/);
  assert.match(view, /hideTakenSlots/);
  assert.match(respond, /claim_offered_slot/);
  assert.match(respond, /request_times/);
  assert.match(respond, /availableSlots/);
  assert.match(respond, /featureOn\(est\.owner_id, "booking"\)/);
  assert.match(respond, /Please accept the quote first/);
  assert.match(page, /Accept quote/);
  assert.match(page, /Approve and book this time/);
  assert.match(page, /Request other times/);
  assert.match(page, /None of these times work/);
  assert.match(page, /timeZone: tz/);
  assert.match(page, /Member savings/);
  assert.match(send, /Pick a time/);
  assert.match(send, /member_savings/);
  assert.match(send, /good: true/);
  assert.match(sheet, /allows\("booking"\)/);
  assert.match(sheet, /offered_times/);
  assert.match(sql, /claim_offered_slot/);
  assert.match(sql, /plan_allows\(new\.owner_id, 'booking'\)/);
  assert.match(sql, /plan_allows\(est\.owner_id, 'booking'\)/);
  assert.match(sql, /Not applied from this repo/);
  assert.match(sql, /pg_advisory_xact_lock/);
});
