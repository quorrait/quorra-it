import assert from "node:assert/strict";
import test from "node:test";
import { bookableTechs, filterOpenWindows, listOpenSlots, pickTech, type BookableTech, type BusyJob } from "../src/lib/techAvailability.ts";

const TZ = "America/Los_Angeles";
const hours = {
  days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 6, start: "06:00", end: "18:00" })),
  job_minutes: 120,
  buffer_minutes: 0,
  notice_hours: 0,
  max_days: 2,
  tz: TZ,
};

const matt: BookableTech = { id: "1", name: "Matt", role: "Owner", active: true, bookable: true };
const nathaniel: BookableTech = { id: "2", name: "Nathaniel", role: "Technician", active: true, bookable: true };
const office: BookableTech = { id: "3", name: "Office", role: "Office", active: true, bookable: false };

test("office staff are not bookable unless marked", () => {
  const list = bookableTechs([matt, nathaniel, office], {});
  assert.deepEqual(list.map((t) => t.name).sort(), ["Matt", "Nathaniel"]);
});

test("a slot stays open while one bookable tech is free", () => {
  const now = Date.parse("2026-12-21T16:00:00.000Z"); // Monday morning PT
  const jobs: BusyJob[] = [{
    id: "j1",
    start_at: "2026-12-21T16:00:00.000Z",
    end_at: "2026-12-21T18:00:00.000Z",
    assigned_to: "Matt",
    status: "scheduled",
  }];
  const open = listOpenSlots({ hours, techs: [matt, nathaniel], jobs, now, jobMinutes: 120 });
  assert.ok(open.slots.includes("2026-12-21T16:00:00.000Z"));
  const taken = listOpenSlots({
    hours, techs: [matt, nathaniel], now, jobMinutes: 120,
    jobs: [
      ...jobs,
      { id: "j2", start_at: "2026-12-21T16:00:00.000Z", end_at: "2026-12-21T18:00:00.000Z", assigned_to: "Nathaniel", status: "scheduled" },
    ],
  });
  assert.equal(taken.slots.includes("2026-12-21T16:00:00.000Z"), false);
});

test("an unassigned overlapping job uses up one free tech", () => {
  const now = Date.parse("2026-12-21T16:00:00.000Z");
  const jobs: BusyJob[] = [{
    id: "u1",
    start_at: "2026-12-21T16:00:00.000Z",
    end_at: "2026-12-21T18:00:00.000Z",
    assigned_to: "",
    status: "scheduled",
  }];
  const one = listOpenSlots({ hours, techs: [matt], jobs, now, jobMinutes: 120 });
  assert.equal(one.slots.includes("2026-12-21T16:00:00.000Z"), false);
  const two = listOpenSlots({ hours, techs: [matt, nathaniel], jobs, now, jobMinutes: 120 });
  assert.ok(two.slots.includes("2026-12-21T16:00:00.000Z"));
});

test("personal hours hide a tech outside their day", () => {
  const now = Date.parse("2026-12-21T16:00:00.000Z");
  const morning: BookableTech = { ...nathaniel, hours: { days: hours.days.map((d, i) => i === 1 ? { open: true, start: "06:00", end: "10:00" } : d) } };
  const open = listOpenSlots({ hours, techs: [morning], jobs: [], now, jobMinutes: 120 });
  assert.ok(open.slots.includes("2026-12-21T16:00:00.000Z")); // 8 AM PT
  assert.equal(open.slots.includes("2026-12-21T20:00:00.000Z"), false); // noon PT
});

test("offered windows hide when every bookable tech is busy", () => {
  const slots = [{ start: "2026-12-21T16:00:00.000Z", end: "2026-12-21T18:00:00.000Z" }];
  const jobs: BusyJob[] = [
    { id: "a", start_at: slots[0].start, end_at: slots[0].end, assigned_to: "Matt", status: "scheduled" },
    { id: "b", start_at: slots[0].start, end_at: slots[0].end, assigned_to: "Nathaniel", status: "scheduled" },
  ];
  assert.equal(filterOpenWindows({ hours, techs: [matt, nathaniel], jobs, slots }).length, 0);
  assert.equal(pickTech([nathaniel], jobs, Date.parse(slots[0].start), TZ)?.name, "Nathaniel");
});
