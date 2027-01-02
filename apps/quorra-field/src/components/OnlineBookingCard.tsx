import { useEffect, useMemo, useState } from "react";
import { useData } from "../lib/app";
import {
  ARRIVAL_WINDOWS,
  BOOKING_DURATIONS,
  BUFFER_CHOICES,
  buildOnlineBookingSave,
  durationSelectValue,
  formatZipList,
  jobTypeBookingPatch,
  newScreeningId,
  parseDurationSelect,
  serviceDraftFromType,
  zipLimitError,
  type ServiceDraft,
} from "../lib/bookingEditor";
import { bookPreviewUrl, bookUrl } from "../lib/publicLinks";
import { errMsg } from "../lib/errors";
import type { BusinessHours, DayHours, JobType, OnlineBooking, ScreeningQuestion } from "../lib/types";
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

function questionsFromSaved(saved: OnlineBooking): ScreeningQuestion[] {
  return (saved.screening_questions ?? []).map((q) => ({
    id: q.id,
    question: q.question ?? "",
    stop_on: q.stop_on === "yes" || q.stop_on === "no" ? q.stop_on : null,
    stop_message: q.stop_message ?? "",
  }));
}

function draftsFromTypes(types: JobType[]): Record<string, ServiceDraft> {
  const out: Record<string, ServiceDraft> = {};
  for (const t of types) out[t.id] = serviceDraftFromType(t);
  return out;
}

function previewSrc(live: string, fallback: string, nonce: number): string {
  const base = live || fallback;
  if (!base) return "";
  return `${base}${base.includes("?") ? "&" : "?"}preview=${nonce}`;
}

/** Public booking page: services, pricing, ZIP gate, questions, hours, and a live preview. */
export default function OnlineBookingCard() {
  const { store, business, team, jobTypes, refresh, allows, checklistReady } = useData();
  const toast = useToast();
  const saved = business.online_booking ?? {};
  const [enabled, setEnabled] = useState(Boolean(saved.enabled));
  const [typeIds, setTypeIds] = useState<string[]>(saved.job_type_ids ?? []);
  const [memberIds, setMemberIds] = useState<string[]>(saved.member_ids ?? []);
  const [hours, setHours] = useState(() => bookingHoursOf(saved, business.hours));
  const [limitZips, setLimitZips] = useState((saved.allowed_zips ?? []).length > 0);
  const [zipText, setZipText] = useState(() => formatZipList(saved.allowed_zips));
  const [outOfArea, setOutOfArea] = useState(saved.out_of_area_message ?? "");
  const [questions, setQuestions] = useState<ScreeningQuestion[]>(() => questionsFromSaved(saved));
  const [nextDayOnly, setNextDayOnly] = useState(Boolean(saved.next_working_day_only));
  const [arrivalWindow, setArrivalWindow] = useState(saved.arrival_window_minutes && saved.arrival_window_minutes > 0 ? saved.arrival_window_minutes : 0);
  const [dailyLimit, setDailyLimit] = useState(saved.daily_limit == null ? "" : String(saved.daily_limit));
  const [drafts, setDrafts] = useState<Record<string, ServiceDraft>>(() => draftsFromTypes(jobTypes));
  const [newService, setNewService] = useState("");
  const [adding, setAdding] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [widePreview, setWidePreview] = useState(() => (typeof window !== "undefined" ? window.matchMedia("(min-width: 1100px)").matches : false));
  const live = bookUrl(business.lead_key, business.name);
  const preview = bookPreviewUrl(business.name);
  const iframeSrc = previewSrc(live, preview, previewNonce);
  const bookableTeam = team.filter((m) => m.active);
  const activeTypes = jobTypes.filter((t) => t.active !== false).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name));

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1100px)");
    const apply = () => setWidePreview(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    setDrafts((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const t of jobTypes) {
        if (!next[t.id]) {
          next[t.id] = serviceDraftFromType(t);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [jobTypes]);

  const payload = useMemo(() => buildOnlineBookingSave(saved, {
    enabled, job_type_ids: typeIds, member_ids: memberIds, hours, limitZips, zipText,
    out_of_area_message: outOfArea, screening_questions: questions, next_working_day_only: nextDayOnly,
    arrival_window_minutes: arrivalWindow, daily_limit: dailyLimit,
  }), [saved, enabled, typeIds, memberIds, hours, limitZips, zipText, outOfArea, questions, nextDayOnly, arrivalWindow, dailyLimit]);

  const servicesDirty = activeTypes.some((t) => {
    const d = drafts[t.id] ?? serviceDraftFromType(t);
    const savedDraft = serviceDraftFromType(t);
    return d.duration_minutes !== savedDraft.duration_minutes
      || d.booking_price_label.trim() !== savedDraft.booking_price_label.trim()
      || d.booking_description.trim() !== savedDraft.booking_description.trim();
  });

  const dirty = useMemo(() => {
    const baseline = buildOnlineBookingSave(saved, {
      enabled: Boolean(saved.enabled),
      job_type_ids: saved.job_type_ids ?? [],
      member_ids: saved.member_ids ?? [],
      hours: bookingHoursOf(saved, business.hours),
      limitZips: (saved.allowed_zips ?? []).length > 0,
      zipText: formatZipList(saved.allowed_zips),
      out_of_area_message: saved.out_of_area_message ?? "",
      screening_questions: questionsFromSaved(saved),
      next_working_day_only: Boolean(saved.next_working_day_only),
      arrival_window_minutes: saved.arrival_window_minutes && saved.arrival_window_minutes > 0 ? saved.arrival_window_minutes : 0,
      daily_limit: saved.daily_limit == null ? "" : String(saved.daily_limit),
    });
    return JSON.stringify(payload) !== JSON.stringify(baseline) || servicesDirty;
  }, [payload, saved, business.hours, servicesDirty]);

  async function save() {
    const zipProblem = zipLimitError(limitZips, zipText);
    if (zipProblem) {
      toast(zipProblem);
      return;
    }
    try {
      for (const t of jobTypes) {
        const d = drafts[t.id];
        if (!d) continue;
        const next = jobTypeBookingPatch(t, d);
        if (
          next.duration_minutes !== (t.duration_minutes ?? null)
          || (next.booking_price_label ?? null) !== (t.booking_price_label ?? null)
          || (next.booking_description ?? null) !== (t.booking_description ?? null)
        ) {
          await store.saveRow("job_types", next);
        }
      }
      await store.saveBusiness({ online_booking: payload });
      await refresh();
      setPreviewNonce((n) => n + 1);
      toast("Online booking saved");
    } catch (e) {
      toast(errMsg(e, "Could not save. Apply the latest database update first."));
    }
  }
  useRegisterSave("online-booking", dirty, save);

  const day = (i: number, p: Partial<DayHours>) => setHours({ ...hours, days: hours.days.map((d, j) => (j === i ? { ...d, ...p } : d)) });
  const toggle = (list: string[], id: string, set: (v: string[]) => void) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const offeredIds = typeIds.length ? typeIds : activeTypes.map((t) => t.id);
  const toggleService = (id: string) => {
    const current = offeredIds;
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    const allOn = activeTypes.length > 0 && activeTypes.every((t) => next.includes(t.id));
    setTypeIds(allOn ? [] : next);
  };
  const copy = async (text: string, msg: string) => {
    try { await navigator.clipboard.writeText(text); toast(msg); }
    catch { toast("Copy failed. Select the text and copy it manually."); }
  };
  const embed = `<iframe src="${live || "https://your-booking-link"}" title="Book a visit" style="width:100%;max-width:600px;height:760px;border:0" loading="lazy"></iframe>`;
  const setDraft = (id: string, patch: Partial<ServiceDraft>) => setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { duration_minutes: null, booking_price_label: "", booking_description: "" }), ...patch } }));
  const setQuestion = (id: string, patch: Partial<ScreeningQuestion>) => setQuestions((rows) => rows.map((q) => (q.id === id ? { ...q, ...patch } : q)));

  async function addService() {
    const name = newService.trim();
    if (!name) return toast("Name the service");
    if (jobTypes.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) return toast("You already have a service with this name");
    setAdding(true);
    try {
      const created = await store.saveRow("job_types", {
        name, active: true, sort_order: jobTypes.reduce((n, t) => Math.max(n, t.sort_order ?? 0), 0) + 1,
        doc_template_id: null, duration_minutes: null, booking_price_label: null, booking_description: null,
      });
      if (typeIds.length) setTypeIds([...typeIds, created.id]);
      setNewService("");
      await refresh();
      toast("Service added");
    } catch (e) {
      toast(errMsg(e, "Could not add the service. Apply the latest database update first."));
    } finally {
      setAdding(false);
    }
  }

  const previewPanel = (
    <div className="book-preview-body">
      {widePreview && <div className="bold small">Live preview</div>}
      {iframeSrc ? (
        <div className="book-phone">
          <iframe key={iframeSrc} title="Online booking preview" src={iframeSrc} />
        </div>
      ) : (
        <div className="small muted">The preview appears once this page can load the booking form.</div>
      )}
      <div className="row wrap">
        {(live || preview) && <a className="btn" href={live || preview} target="_blank" rel="noopener">Test live preview</a>}
      </div>
      <div className="small muted">{live ? "Shows the saved booking page. Save changes to refresh it." : "Demo preview. Your live link appears once the account is connected."}</div>
    </div>
  );

  return (
    <div className="card stack book-editor">
      <div className="stack">
        <div>
          <div className="card-title" style={{ margin: 0 }}>Online booking</div>
          <p className="small muted" style={{ margin: "6px 0 0" }}>Customers pick a service and an open time. The visit is added as a scheduled job. The older Request service form still creates a lead.</p>
        </div>
        {!allows("booking") && <div className="notice">Customer booking is on the Essentials plan.</div>}

        <div className="opt-group book-status">
          <h4>Status and link</h4>
          <label className="check-row"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enable online booking</label>
          <Field label="Public booking link">
            <input className="input book-link" readOnly value={live || "Available on live accounts"} onFocus={(e) => e.currentTarget.select()} aria-label="Public booking link" />
          </Field>
          <div className="row wrap">
            <button className="btn" type="button" onClick={() => live ? void copy(live, "Booking link copied") : toast("The live booking link appears once this account is connected.")}>Copy link</button>
            {(live || preview) && <a className="btn" href={live || preview} target="_blank" rel="noopener">Open</a>}
            <button className="btn" type="button" onClick={() => live ? void copy(embed, "Embed code copied") : toast("The embed code appears once this account is connected.")}>Copy embed code</button>
          </div>
          <Field label="Embed on your website">
            <textarea className="textarea" readOnly rows={3} value={embed} onFocus={(e) => e.currentTarget.select()} aria-label="Booking embed code" />
          </Field>
        </div>

        {!widePreview && (
          <details className="book-preview-fold">
            <summary>Live preview</summary>
            {previewPanel}
          </details>
        )}

        <div className="opt-group">
          <h4>Service area</h4>
          <label className="check-row"><input type="checkbox" checked={limitZips} onChange={(e) => setLimitZips(e.target.checked)} /> Limit to specific ZIP codes</label>
          {limitZips && (
            <>
              <Field label="Allowed ZIP codes">
                <input className="input" value={zipText} onChange={(e) => setZipText(e.target.value)} placeholder="95678, 95648, 95661" inputMode="numeric" />
              </Field>
              <div className="small muted">Separate codes with commas or spaces. Each one is saved as a 5-digit ZIP.</div>
              <Field label="Out-of-area message">
                <textarea className="textarea" rows={2} value={outOfArea} onChange={(e) => setOutOfArea(e.target.value)} placeholder="Sorry, we don't currently service that ZIP code. Please call or text us." />
              </Field>
            </>
          )}
        </div>

        <div className="opt-group">
          <h4>Services and upfront pricing</h4>
          <div className="small muted">Checked services show on the booking page. Duration, price pill, and the upfront note appear before the customer picks a time.</div>
          {activeTypes.length === 0 && <div className="small muted">No services yet. Add one below so customers have something to book.</div>}
          {activeTypes.map((t) => {
            const d = drafts[t.id] ?? serviceDraftFromType(t);
            const offered = offeredIds.includes(t.id);
            return (
              <div key={t.id} className="book-svc">
                <label className="book-svc-head check-row">
                  <input
                    type="checkbox"
                    checked={offered}
                    onChange={() => toggleService(t.id)}
                  />
                  <span className="title">{t.name}</span>
                  {offered && <span className="badge good">Online</span>}
                </label>
                <div className="grid2 stack-sm">
                  <Field label="Duration">
                    <select className="select" value={durationSelectValue(d.duration_minutes)} onChange={(e) => setDraft(t.id, { duration_minutes: parseDurationSelect(e.target.value) })}>
                      {BOOKING_DURATIONS.map((opt) => <option key={opt.label} value={opt.minutes == null ? "" : String(opt.minutes)}>{opt.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Price pill">
                    <input className="input" value={d.booking_price_label} onChange={(e) => setDraft(t.id, { booking_price_label: e.target.value })} placeholder="$75 toward repair" />
                  </Field>
                </div>
                <Field label="Upfront note">
                  <textarea className="textarea" rows={2} value={d.booking_description} onChange={(e) => setDraft(t.id, { booking_description: e.target.value })} placeholder="Shown before the customer picks a time" />
                </Field>
              </div>
            );
          })}
          {checklistReady && (
            <div className="book-add">
              <Field label="Add a service">
                <input className="input" value={newService} onChange={(e) => setNewService(e.target.value)} placeholder="Find a leak" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addService(); } }} />
              </Field>
              <button className="btn" type="button" disabled={adding} onClick={() => void addService()}>{adding ? "Adding..." : "+ Add service"}</button>
            </div>
          )}
        </div>

        <div className="opt-group">
          <h4>Pre-booking questions</h4>
          <div className="small muted">Yes/No questions customers answer before they pick a time. A stop answer ends the booking and shows your call-us message.</div>
          {questions.map((q) => (
            <div key={q.id} className="book-q">
              <Field label="Question">
                <input className="input" value={q.question} onChange={(e) => setQuestion(q.id, { question: e.target.value })} placeholder="Do you own the home?" />
              </Field>
              <Field label="Stop booking if">
                <select className="select" value={q.stop_on ?? ""} onChange={(e) => setQuestion(q.id, { stop_on: e.target.value === "yes" || e.target.value === "no" ? e.target.value : null })}>
                  <option value="">Don't stop</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </Field>
              {(q.stop_on === "yes" || q.stop_on === "no") && (
                <Field label="Call-us message">
                  <input className="input" value={q.stop_message ?? ""} onChange={(e) => setQuestion(q.id, { stop_message: e.target.value })} placeholder="Please call us so we can help right away." />
                </Field>
              )}
              <div><button className="btn sm danger" type="button" onClick={() => setQuestions(questions.filter((row) => row.id !== q.id))}>Remove</button></div>
            </div>
          ))}
          <div>
            <button className="btn" type="button" onClick={() => setQuestions([...questions, { id: newScreeningId(), question: "", stop_on: null, stop_message: "" }])}>+ Add question</button>
          </div>
        </div>

        <div className="opt-group">
          <h4>Scheduling rules</h4>
          <label className="check-row"><input type="checkbox" checked={nextDayOnly} onChange={(e) => setNextDayOnly(e.target.checked)} /> Never same day (next working day earliest)</label>
          <div className="grid2 stack-sm">
            <Field label="Arrival window">
              <select className="select" value={String(arrivalWindow)} onChange={(e) => setArrivalWindow(Number(e.target.value) || 0)}>
                {ARRIVAL_WINDOWS.map((opt) => <option key={opt.minutes} value={opt.minutes}>{opt.label}</option>)}
              </select>
            </Field>
            <Field label="Buffer between jobs">
              <select className="select" value={String(BUFFER_CHOICES.includes(hours.buffer_minutes as typeof BUFFER_CHOICES[number]) ? hours.buffer_minutes : hours.buffer_minutes)} onChange={(e) => setHours({ ...hours, buffer_minutes: Number(e.target.value) || 0 })}>
                {[...new Set([...BUFFER_CHOICES, hours.buffer_minutes ?? 0])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} min</option>)}
              </select>
            </Field>
            <Field label="Daily online booking limit">
              <input className="input" inputMode="numeric" value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value.replace(/\D/g, ""))} placeholder="Unlimited" />
            </Field>
          </div>
          <div className="small muted">Leave the daily limit blank for no cap. Buffer is the gap kept between jobs on the booking calendar.</div>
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
                {d.open ? (<><input className="input" style={{ width: 150 }} type="time" value={d.start} onChange={(e) => day(i, { start: e.target.value })} /><span className="muted">to</span><input className="input" style={{ width: 150 }} type="time" value={d.end} onChange={(e) => day(i, { end: e.target.value })} /></>) : <span className="muted small">Closed</span>}
              </div>
            ))}
          </details>
          <div className="grid2 stack-sm">
            <Field label="Visit length (minutes)"><input className="input" inputMode="numeric" value={hours.job_minutes} onChange={(e) => setHours({ ...hours, job_minutes: Math.max(15, parseInt(e.target.value.replace(/\D/g, ""), 10) || 0) })} /></Field>
            <Field label="Time zone"><input className="input" value={hours.tz} onChange={(e) => setHours({ ...hours, tz: e.target.value })} /></Field>
          </div>
        </div>
        <div className="small muted">Each bookable person can also have their own hours on the Team page. {bookableTeam.filter((m) => m.bookable ?? defaultBookableRole(m.role)).length} people are bookable right now.</div>
      </div>

      {widePreview && <div className="book-preview-col">{previewPanel}</div>}
    </div>
  );
}
