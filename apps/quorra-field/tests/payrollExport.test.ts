import { test } from "node:test";
import assert from "node:assert/strict";
import { adpRows } from "../src/lib/payrollExport";
import type { TeamMember, TimeEntry } from "../src/lib/types";

const m = { id: "m1", name: "Sam Lee", email: "sam@x.com" } as TeamMember;
const e = (s: string, en: string | null, ot = 0): TimeEntry => ({ id: s, member_id: "m1", job_id: null, start_at: s, end_at: en, note: "", overtime_minutes: ot });

test("adds up a day and splits overtime", () => {
  const rows = adpRows([m], [e("2026-11-02T08:00:00Z", "2026-11-02T12:00:00Z"), e("2026-11-02T13:00:00Z", "2026-11-02T19:00:00Z", 120)], "2026-11-01", "2026-11-07");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], ["Lee", "Sam", "sam@x.com", "2026-11-02", 8, 2]);
});
test("skips open entries and dates outside the range", () => {
  const rows = adpRows([m], [e("2026-11-02T08:00:00Z", null), e("2026-12-02T08:00:00Z", "2026-12-02T10:00:00Z")], "2026-11-01", "2026-11-07");
  assert.equal(rows.length, 1);
});
