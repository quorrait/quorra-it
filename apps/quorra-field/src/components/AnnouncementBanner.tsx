import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import { useAuth } from "../lib/app";
import {
  ANNOUNCEMENT_COLUMNS,
  announcementFilter,
  announcementLink,
  forBusiness,
  linkLabel,
  parseAnnouncements,
  readDismissed,
  storageKey,
  visibleAnnouncements,
  withDismissed,
  type Announcement,
} from "../lib/announcements";
import { supabase } from "../lib/supabase";

async function openExternal(href: string) {
  if (Capacitor.isNativePlatform()) {
    await Browser.open({ url: href }).catch(() => undefined);
    return;
  }
  window.open(href, "_blank", "noopener,noreferrer");
}

/** Current Hub announcements, under the app bar in the browser and the native shell. */
export default function AnnouncementBanner() {
  const { email } = useAuth();
  const [rows, setRows] = useState<Announcement[]>([]);
  const [dismissed, setDismissed] = useState<string[]>([]);

  useEffect(() => {
    let raw: string | null = null;
    try { raw = localStorage.getItem(storageKey(email)); } catch { raw = null; }
    setDismissed(readDismissed(raw));
  }, [email]);

  useEffect(() => {
    if (!email || !supabase) {
      setRows([]);
      return;
    }
    let live = true;
    void (async () => {
      const business = await supabase!.from("business").select("owner_id").maybeSingle();
      if (!live || business.error) return;
      const ownerId = business.data && typeof business.data === "object" ? (business.data as { owner_id?: unknown }).owner_id : null;
      const filter = announcementFilter(ownerId);
      if (!filter) {
        setRows([]);
        return;
      }
      const { data, error } = await supabase!
        .from("announcements")
        .select(ANNOUNCEMENT_COLUMNS)
        .or(filter)
        .order("starts_at", { ascending: false });
      if (!live || error) return;
      setRows(forBusiness(parseAnnouncements(data), typeof ownerId === "string" ? ownerId : null));
    })();
    return () => { live = false; };
  }, [email]);

  const shown = visibleAnnouncements(rows, new Set(dismissed));
  if (!shown.length) return null;

  const dismiss = (row: Announcement) => {
    if (!row.dismissible) return;
    const next = withDismissed(dismissed, row.id);
    setDismissed(next);
    try { localStorage.setItem(storageKey(email), JSON.stringify(next)); } catch { /* storage blocked */ }
  };

  return (
    <div className="announcements no-print">
      {shown.map((row) => {
        const link = announcementLink(row.link_url);
        const label = linkLabel(row.link_label);
        return (
          <div key={row.id} className={`announce announce-${row.level}`} role={row.level === "critical" || row.level === "warning" ? "alert" : "status"}>
            <div>
              <strong>{row.title}</strong>
              {row.body ? <div className="announce-text">{row.body}</div> : null}
            </div>
            {(link || row.dismissible) && (
              <div className="announce-actions">
                {link?.kind === "app" && <Link className="btn sm" to={link.to}>{label}</Link>}
                {link?.kind === "external" && <button type="button" className="btn sm" onClick={() => void openExternal(link.href)}>{label}</button>}
                {row.dismissible && <button type="button" className="btn sm" onClick={() => dismiss(row)}>Got it</button>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
