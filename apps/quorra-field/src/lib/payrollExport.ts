import type { TeamMember, TimeEntry } from "./types";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** One row per person per day: regular and overtime hours, ready for ADP's timecard import. Open (still clocked in) entries are skipped. */
export function adpRows(team: TeamMember[], entries: TimeEntry[], fromISO: string, toISO: string): (string | number)[][] {
  const byKey = new Map<string, { m: TeamMember; day: string; reg: number; ot: number }>();
  for (const e of entries) {
    if (!e.end_at) continue;
    const day = e.start_at.slice(0, 10);
    if (day < fromISO || day > toISO) continue;
    const m = team.find((t) => t.id === e.member_id);
    if (!m) continue;
    const total = Math.max(0, (new Date(e.end_at).getTime() - new Date(e.start_at).getTime()) / 36e5);
    const ot = Math.min(total, (e.overtime_minutes ?? 0) / 60);
    const k = `${m.id}|${day}`;
    const cur = byKey.get(k) ?? { m, day, reg: 0, ot: 0 };
    cur.reg += total - ot; cur.ot += ot;
    byKey.set(k, cur);
  }
  const rows = [...byKey.values()].sort((a, b) => a.m.name.localeCompare(b.m.name) || a.day.localeCompare(b.day));
  return [
    ["Last Name", "First Name", "Work Email", "Date", "Regular Hours", "Overtime Hours"],
    ...rows.map(({ m, day, reg, ot }) => {
      const parts = m.name.trim().split(/\s+/);
      const first = parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0] ?? "";
      const last = parts.length > 1 ? parts[parts.length - 1] : "";
      return [last, first, m.email, day, r2(reg), r2(ot)];
    }),
  ];
}
