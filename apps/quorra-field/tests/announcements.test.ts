import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  announcementLink,
  linkLabel,
  parseAnnouncements,
  readDismissed,
  storageKey,
  visibleAnnouncements,
  withDismissed,
  type Announcement,
} from "../src/lib/announcements.ts";

function row(partial: Partial<Announcement> & Pick<Announcement, "id" | "level" | "dismissible">): Announcement {
  return { title: partial.id, body: "", link_url: null, link_label: null, starts_at: "", ...partial };
}

test("dismissed announcements stay hidden for that person, and a non-dismissible critical stays", () => {
  const rows = [
    row({ id: "info-1", level: "info", dismissible: true }),
    row({ id: "crit", level: "critical", dismissible: false, title: "Outage" }),
    row({ id: "warn", level: "warning", dismissible: true }),
    row({ id: "ok", level: "success", dismissible: true }),
  ];
  const dismissed = new Set(withDismissed(["info-1", "crit"], "warn"));
  const shown = visibleAnnouncements(rows, dismissed).map((item) => item.id);
  assert.deepEqual(shown, ["crit", "ok"]);
});

test("dismissal is stored per email and ignores a bad saved list", () => {
  assert.equal(storageKey("Owner@Example.com"), "qd-announcements-dismissed:owner@example.com");
  assert.notEqual(storageKey("owner@example.com"), storageKey("tech@example.com"));
  assert.deepEqual(readDismissed(null), []);
  assert.deepEqual(readDismissed("nope"), []);
  assert.deepEqual(readDismissed(JSON.stringify(["a", 2, "", "b"])), ["a", "b"]);
  assert.deepEqual(withDismissed(["a"], "a"), ["a"]);
});

test("the link button accepts an in-app path or an http page, and rejects a script URL", () => {
  assert.deepEqual(announcementLink("  /billing  "), { kind: "app", to: "/billing" });
  assert.deepEqual(announcementLink("https://quorrait.com/status"), { kind: "external", href: "https://quorrait.com/status" });
  assert.equal(announcementLink("javascript:alert(1)"), null);
  assert.equal(announcementLink("//evil.example"), null);
  assert.equal(announcementLink(""), null);
  assert.equal(linkLabel("  Read more  "), "Read more");
  assert.equal(linkLabel("  "), "Open");
});

test("a fetched row keeps its level and drops a blank title", () => {
  const parsed = parseAnnouncements([
    { id: "1", title: " Hello ", body: "Line\n2", level: "success", link_url: "https://example.com", link_label: "Details", dismissible: true, starts_at: "2026-01-01" },
    { id: "2", title: "   ", body: "nope", level: "info" },
    { id: "3", title: "Stay", body: "up", level: "nope", dismissible: false },
  ]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, "Hello");
  assert.equal(parsed[0].level, "success");
  assert.equal(parsed[1].level, "info");
  assert.equal(parsed[1].dismissible, false);
});

test("the banner sits in the signed-in layout, including the native shell", () => {
  const layout = readFileSync(new URL("../src/components/Layout.tsx", import.meta.url), "utf8");
  const banner = readFileSync(new URL("../src/components/AnnouncementBanner.tsx", import.meta.url), "utf8");
  assert.match(layout, /<AnnouncementBanner \/>/);
  assert.doesNotMatch(layout, /isIOSNative\(\) && <AnnouncementBanner/);
  assert.match(banner, /Capacitor\.isNativePlatform\(\)/);
  assert.match(banner, /Browser\.open/);
  assert.match(banner, /localStorage\.setItem\(storageKey\(email\)/);
});

test("signed-in people can read live announcements and cannot write them", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0063_announcements.sql", import.meta.url), "utf8");
  assert.match(sql, /create table if not exists public\.announcements/);
  assert.match(sql, /level text not null default 'info' check \(level in \('info', 'success', 'warning', 'critical'\)\)/);
  assert.match(sql, /dismissible boolean not null default true/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /grant select on table public\.announcements to authenticated/);
  assert.match(sql, /revoke all on table public\.announcements from anon, authenticated/);
  assert.match(sql, /for select/);
  assert.match(sql, /to authenticated/);
  assert.match(sql, /active/);
  assert.match(sql, /starts_at <= now\(\)/);
  assert.match(sql, /ends_at is null or ends_at > now\(\)/);
  assert.doesNotMatch(sql, /for insert/);
  assert.doesNotMatch(sql, /for update/);
  assert.doesNotMatch(sql, /for delete/);
  assert.doesNotMatch(sql, /grant insert|grant update|grant delete|grant all/i);
});
