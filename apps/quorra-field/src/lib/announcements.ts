/** Hub announcements. Dismissal is stored on this device, one list per signed-in email. */

export const ANNOUNCEMENT_LEVELS = ["info", "success", "warning", "critical"] as const;
export type AnnouncementLevel = (typeof ANNOUNCEMENT_LEVELS)[number];

export interface Announcement {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
  link_url: string | null;
  link_label: string | null;
  dismissible: boolean;
  starts_at: string;
}

export const ANNOUNCEMENT_COLUMNS = "id,title,body,level,link_url,link_label,dismissible,starts_at";

const LEVEL_RANK: Record<AnnouncementLevel, number> = { critical: 0, warning: 1, success: 2, info: 3 };

export function storageKey(email: string | null | undefined): string {
  const who = (email ?? "").trim().toLowerCase();
  return who ? `qd-announcements-dismissed:${who}` : "qd-announcements-dismissed";
}

export function readDismissed(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string" && id.length > 0);
  } catch {
    return [];
  }
}

export function withDismissed(current: readonly string[], id: string): string[] {
  if (!id || current.includes(id)) return [...current];
  return [...current, id];
}

export function isShown(row: Pick<Announcement, "id" | "dismissible">, dismissed: ReadonlySet<string>): boolean {
  if (!row.dismissible) return true;
  return !dismissed.has(row.id);
}

/** Live rows the person has not dismissed. Critical and any other non-dismissible row stays. */
export function visibleAnnouncements<T extends Pick<Announcement, "id" | "dismissible" | "level">>(rows: readonly T[], dismissed: ReadonlySet<string>): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => isShown(row, dismissed))
    .sort((a, b) => LEVEL_RANK[a.row.level] - LEVEL_RANK[b.row.level] || a.index - b.index)
    .map(({ row }) => row);
}

function asLevel(value: unknown): AnnouncementLevel {
  return ANNOUNCEMENT_LEVELS.includes(value as AnnouncementLevel) ? (value as AnnouncementLevel) : "info";
}

export function parseAnnouncements(data: unknown): Announcement[] {
  if (!Array.isArray(data)) return [];
  const rows: Announcement[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : "";
    const title = typeof row.title === "string" ? row.title.trim() : "";
    if (!id || !title) continue;
    rows.push({
      id,
      title,
      body: typeof row.body === "string" ? row.body : "",
      level: asLevel(row.level),
      link_url: typeof row.link_url === "string" ? row.link_url : null,
      link_label: typeof row.link_label === "string" ? row.link_label : null,
      dismissible: row.dismissible !== false,
      starts_at: typeof row.starts_at === "string" ? row.starts_at : "",
    });
  }
  return rows;
}

export type AnnouncementLink = { kind: "app"; to: string } | { kind: "external"; href: string };

/** In-app path, or an http(s) page. Anything else (javascript:, data:) is dropped. */
export function announcementLink(raw: string | null | undefined): AnnouncementLink | null {
  const url = (raw ?? "").trim();
  if (!url) return null;
  if (url.startsWith("/") && !url.startsWith("//")) return { kind: "app", to: url };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return { kind: "external", href: parsed.toString() };
  } catch {
    return null;
  }
}

export function linkLabel(raw: string | null | undefined): string {
  const label = (raw ?? "").trim();
  return label || "Open";
}
