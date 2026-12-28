import { useMemo, useState } from "react";
import { useData } from "../lib/app";
import { bookPreviewUrl, bookUrl } from "../lib/publicLinks";
import { errMsg } from "../lib/errors";
import type { BusinessHours, DayHours, OnlineBooking } from "../lib/types";
import { DEFAULT_DAYS, hoursOf } from "./BusinessSetupCards";
import { Field, useToast } from "./ui";
import { useRegisterSave } from "../lib/saveAll";
import { defaultBookableRole } from "../lib/techAvailability";

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function bookingHoursOf(booking: OnlineBooking | undefined, businessHours?: BusinessHours): Required<BusinessHours> {
  const base = hoursOf(businessHours);
  const own = booking?.hours;
  if (!own) return base;
  return hoursOf({ ...base, ...own, days: own.days?.length === 7 ? own.days : base.days });
}

/** Public booking page: which services, who is bookable, and the hours customers see. */
export default function OnlineBookingCard() {
  const { store, business, team, jobTypes, refresh, allows } = useData();
  const toast = useToast();
  const saved = business.online_booking ?? {};
  const [enabled, setEnabled] = useState(Boolean(saved.enabled));
  const [typeIds, setTypeIds] = useState<string[]>(saved.job_type_ids ?? []);
  const [memberIds, setMemberIds] = useState<string[]>(saved.member_ids ?? []);
  const [hours, setHours] = useState(() => bookingHoursOf(saved, business.hours));
  const live = bookUrl(business.lead_key, business.name);
  const preview = bookPreviewUrl(business.name);
  const bookableTeam = team.filter((m) => m.active);
  const dirty = useMemo(() => JSON.stringify({ enabled, typeIds, memberIds, hours }) !== JSON.stringify({
    enabled: Boolean(saved.enabled), typeIds: saved.job_type_ids ?? [], memberIds: saved.member_ids ?? [], hours: bookingHoursOf(saved, business.hours),
  }), [enabled, typeIds, memberIds, hours, saved, business.hours]);

  async function save() {
    const next: OnlineBooking = { enabled, job_type_ids: typeIds, member_ids: memberIds, hours };
    try {
      await store.saveBusiness({ online_booking: next });
      await refresh();
      toast("Online booking saved");
    } catch (e) {
      toast(errMsg(e, "Could not save. Apply the latest database update first."));
    }
  }
  useRegisterSave("online-booking", dirty, save);

  const day = (i: number, p: Partial<DayHours>) => setHours({ ...hours, days: hours.days.map((d, j) => (j === i ? { ...d, ...p } : d)) });
  const toggle = (list: string[], id: string, set: (v: string[]) => void) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <details className="card fold" open>
      <summary><span className="card-title">Online booking</span><span className="small muted">Customers book a visit themselves</span></summary>
      <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>Customers pick a service and an open time. The visit is added as a scheduled job and assigned to a free bookable person. Prices stay hidden on this page. The older Request service form still creates a lead.</p>
        {!allows("booking") && <div className="notice">Customer booking is on the Essentials plan.</div>}
        <label className="check-row"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Turn on the public booking page</label>
        <div className="opt-group">
          <h4>Services customers can book</h4>
          <div className="small muted">Leave all unchecked to offer every active job type. Add types under Job types and checklists, such as Diagnostic or Estimate.</div>
          <div className="chips wrap">
            {jobTypes.filter((t) => t.active !== false).map((t) => (
              <button key={t.id} type="button" className={`chip${typeIds.includes(t.id) ? " on" : ""}`} onClick={() => toggle(typeIds, t.id, setTypeIds)}>{t.name}</button>
            ))}
          </div>
          {jobTypes.length === 0 && <div className="small muted">Add a job type first, then come back here.</div>}
        </div>
        <div className="opt-group">
          <h4>Who customers can book</h4>
          <div className="small muted">Leave all unchecked to use everyone marked bookable on the Team page. Owners, managers, and technicians start as bookable.</div>
          <div className="chips wrap">
            {bookableTeam.map((m) => (
              <button key={m.id} type="button" className={`chip${memberIds.includes(m.id) ? " on" : ""}`} onClick={() => toggle(memberIds, m.id, setMemberIds)}>{m.name} · {m.role}</button>
            ))}
          {bookableTeam.length === 0 && <div className="small muted">The account owner shows here after the latest database update. Add anyone else on the Team page.</div>}
          </div>
        </div>
        <div className="opt-group">
          <h4>Booking hours</h4>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn sm" onClick={() => setHours({ ...hours, days: hours.days.map((_, i) => ({ open: i >= 1 && i <= 6, start: "06:00", end: "18:00" })) })}>Mon–Sat 6 AM to 6 PM</button>
            <button type="button" className="btn sm" onClick={() => setHours(hoursOf(business.hours))}>Use open hours</button>
            <button type="button" className="btn sm" onClick={() => setHours({ ...hours, days: DEFAULT_DAYS })}>Weekdays 8 to 5</button>
          </div>
          <details className="inner-fold"><summary>Hours for each day</summary>
          {hours.days.map((d, i) => (
            <div key={i} className="row wrap" style={{ gap: 10 }}>
              <label className="row" style={{ width: 120 }}><input type="checkbox" checked={d.open} onChange={(e) => day(i, { open: e.target.checked })} /> <b>{DAY[i]}</b></label>
              {d.open ? (<><input className="input" aria-label="Opens at" style={{ width: 150 }} type="time" value={d.start} onChange={(e) => day(i, { start: e.target.value })} /><span className="muted">to</span><input className="input" aria-label="Closes at" style={{ width: 150 }} type="time" value={d.end} onChange={(e) => day(i, { end: e.target.value })} /></>) : <span className="muted small">Closed</span>}
            </div>
          ))}
          </details>
          <div className="grid2 stack-sm">
            <Field label="Visit length (minutes)"><input className="input" inputMode="numeric" value={hours.job_minutes} onChange={(e) => setHours({ ...hours, job_minutes: Math.max(15, parseInt(e.target.value.replace(/\D/g, ""), 10) || 0) })} /></Field>
            <Field label="Time zone"><input className="input" value={hours.tz} onChange={(e) => setHours({ ...hours, tz: e.target.value })} /></Field>
          </div>
        </div>
        <div className="row wrap">
          {(live || preview) && <a className="btn" href={live || preview} target="_blank" rel="noopener">Open booking page</a>}
          {live && <button className="btn" type="button" onClick={async () => { try { await navigator.clipboard.writeText(live); toast("Booking link copied"); } catch { toast("Copy failed"); } }}>Copy link</button>}
        </div>
        {live && <div className="small muted">Share {live}</div>}
        <div className="small muted">Each bookable person can also have their own hours on the Team page. {bookableTeam.filter((m) => m.bookable ?? defaultBookableRole(m.role)).length} people are bookable right now.</div>
      </div>
    </details>
  );
}
