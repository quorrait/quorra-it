import { useEffect, useMemo, useState } from "react";
import { useData } from "../lib/app";
import {
  ARRIVAL_WINDOWS,
  BOOKING_DURATIONS,
  BUFFER_CHOICES,
  buildOnlineBookingSave,
  clampVisitMinutes,
  durationSelectValue,
  formatZipList,
  jobTypeBookingFields,
  newScreeningId,
  nextOfferedServiceIds,
  parseDurationSelect,
  serviceDraftFromType,
  timezoneChoices,
  timezoneSaveError,
  zipLimitError,
  bookingAlertSaveError,
  type ServiceDraft,
} from "../lib/bookingEditor";
import { signalEmailError, webhookUrlError } from "../lib/bookingOps";
import { bookPreviewUrl, bookUrl } from "../lib/publicLinks";
import { errMsg } from "../lib/errors";
import type { BusinessHours, DayHours, JobType, New, OnlineBooking, ScreeningQuestion } from "../lib/types";
import { DEFAULT_DAYS, hoursOf } from "./BusinessSetupCards";
import { Field, useToast } from "./ui";
import { useRegisterSave } from "../lib/saveAll";
import { defaultBookableRole } from "../lib/techAvailability";

const DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const LAST_SERVICE_NOTE = "Keep at least one service checked, or turn online booking off above.";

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
  return `${base}${base.includes("?") ? "&" : "?"}preview=1&pv=${nonce}`;
}

/** Public booking page: services, pricing, ZIP gate, questions, hours, and a live preview. */
export default function OnlineBookingCard() {
  const { store, business, team, jobTypes, refresh, allows } = useData();
  const toast = useToast();
  const saved = business.online_booking ?? {};
  const [enabled, setEnabled] = useState(Boolean(saved.enabled));
  const [typeIds, setTypeIds] = useState<string[]>(saved.job_type_ids ?? []);
  const [memberIds, setMemberIds] = useState<string[]>(saved.member_ids ?? []);
  const [hours, setHours] = useState(() => bookingHoursOf(saved, business.hours));
  const [jobMinutesText, setJobMinutesText] = useState(() => String(bookingHoursOf(saved, business.hours).job_minutes));
  const [hoursEdited, setHoursEdited] = useState(false);
  const [clearHoursOverride, setClearHoursOverride] = useState(false);
  const [limitZips, setLimitZips] = useState((saved.allowed_zips ?? []).length > 0);
  const [zipText, setZipText] = useState(() => formatZipList(saved.allowed_zips));
  const [outOfArea, setOutOfArea] = useState(saved.out_of_area_message ?? "");
  const [questions, setQuestions] = useState<ScreeningQuestion[]>(() => questionsFromSaved(saved));
  const [nextDayOnly, setNextDayOnly] = useState(Boolean(saved.next_working_day_only));
  const [arrivalWindow, setArrivalWindow] = useState(saved.arrival_window_minutes && saved.arrival_window_minutes > 0 ? saved.arrival_window_minutes : 0);
  const [dailyLimit, setDailyLimit] = useState(saved.daily_limit == null || saved.daily_limit <= 0 ? "" : String(saved.daily_limit));
  const [alertMemberIds, setAlertMemberIds] = useState<string[]>(saved.alert_member_ids ?? []);
  const [signalEmail, setSignalEmail] = useState(saved.signal_email ?? "");
  const [webhookUrl, setWebhookUrl] = useState(saved.webhook_url ?? "");
  const [drafts, setDrafts] = useState<Record<string, ServiceDraft>>(() => draftsFromTypes(jobTypes));
  const [newService, setNewService] = useState("");
  const [adding, setAdding] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [widePreview, setWidePreview] = useState(() => (typeof window !== "undefined" ? window.matchMedia("(min-width: 1100px)").matches : false));
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [serviceNote, setServiceNote] = useState("");
  const live = bookUrl(business.lead_key, business.name);
  const preview = bookPreviewUrl(business.name);
  const iframeSrc = previewSrc(live, preview, previewNonce);
  const bookableTeam = team.filter((m) => m.active);
  const activeTypes = jobTypes.filter((t) => t.active !== false).slice().sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name));
  const hoursForSave = { ...hours, job_minutes: clampVisitMinutes(jobMinutesText) };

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
    enabled, job_type_ids: typeIds, member_ids: memberIds, hours: hoursForSave, limitZips, zipText,
    out_of_area_message: outOfArea, screening_questions: questions, next_working_day_only: nextDayOnly,
    arrival_window_minutes: arrivalWindow, daily_limit: dailyLimit, hoursEdited, clearHoursOverride,
    alert_member_ids: alertMemberIds, signal_email: signalEmail, webhook_url: webhookUrl,
  }), [saved, enabled, typeIds, memberIds, hoursForSave, limitZips, zipText, outOfArea, questions, nextDayOnly, arrivalWindow, dailyLimit, hoursEdited, clearHoursOverride, alertMemberIds, signalEmail, webhookUrl]);

  const servicesDirty = activeTypes.some((t) => {
    const d = drafts[t.id] ?? serviceDraftFromType(t);
    const savedDraft = serviceDraftFromType(t);
    return d.duration_minutes !== savedDraft.duration_minutes
      || d.booking_price_label.trim() !== savedDraft.booking_price_label.trim()
      || d.booking_description.trim() !== savedDraft.booking_description.trim();
  });

  const dirty = useMemo(() => {
    const baselineHours = bookingHoursOf(saved, business.hours);
    const baseline = buildOnlineBookingSave(saved, {
      enabled: Boolean(saved.enabled),
      job_type_ids: saved.job_type_ids ?? [],
      member_ids: saved.member_ids ?? [],
      hours: baselineHours,
      limitZips: (saved.allowed_zips ?? []).length > 0,
      zipText: formatZipList(saved.allowed_zips),
      out_of_area_message: saved.out_of_area_message ?? "",
      screening_questions: questionsFromSaved(saved),
      next_working_day_only: Boolean(saved.next_working_day_only),
      arrival_window_minutes: saved.arrival_window_minutes && saved.arrival_window_minutes > 0 ? saved.arrival_window_minutes : 0,
      daily_limit: saved.daily_limit == null || saved.daily_limit <= 0 ? "" : String(saved.daily_limit),
      alert_member_ids: saved.alert_member_ids ?? [],
      signal_email: saved.signal_email ?? "",
      webhook_url: saved.webhook_url ?? "",
    });
    return JSON.stringify(payload) !== JSON.stringify(baseline) || servicesDirty || hoursEdited || clearHoursOverride;
  }, [payload, saved, business.hours, servicesDirty, hoursEdited, clearHoursOverride]);

  const markHoursEdited = () => {
    setHoursEdited(true);
    setClearHoursOverride(false);
  };
  const updateHours = (next: Required<BusinessHours> | BusinessHours) => {
    setHours(hoursOf(next));
    setJobMinutesText(String(hoursOf(next).job_minutes));
    markHoursEdited();
  };

  async function save() {
    const zipProblem = zipLimitError(limitZips, zipText);
    if (zipProblem) {
      toast(zipProblem);
      return;
    }
    const tzProblem = timezoneSaveError(hours.tz);
    if (tzProblem) {
      toast(tzProblem);
      return;
    }
    const alertProblem = bookingAlertSaveError({ signal_email: signalEmail, webhook_url: webhookUrl });
    if (alertProblem) {
      toast(alertProblem);
      return;
    }
    const visit = clampVisitMinutes(jobMinutesText);
    setJobMinutesText(String(visit));
    try {
      for (const t of jobTypes) {
        const d = drafts[t.id];
        if (!d) continue;
        const fields = jobTypeBookingFields(d);
        if (
          fields.duration_minutes !== (t.duration_minutes ?? null)
          || (fields.booking_price_label ?? null) !== (t.booking_price_label ?? null)
          || (fields.booking_description ?? null) !== (t.booking_description ?? null)
        ) {
          await store.saveRow("job_types", { id: t.id, ...fields } as New<JobType>);
        }
      }
      await store.saveBusiness({ online_booking: buildOnlineBookingSave(saved, {
        enabled, job_type_ids: typeIds, member_ids: memberIds, hours: { ...hours, job_minutes: visit }, limitZips, zipText,
        out_of_area_message: outOfArea, screening_questions: questions, next_working_day_only: nextDayOnly,
        arrival_window_minutes: arrivalWindow, daily_limit: dailyLimit, hoursEdited, clearHoursOverride,
        alert_member_ids: alertMemberIds, signal_email: signalEmail, webhook_url: webhookUrl,
      }) });
      await refresh();
      setHoursEdited(false);
      setClearHoursOverride(false);
      setPreviewNonce((n) => n + 1);
      toast("Online booking saved");
    } catch (e) {
      toast(errMsg(e, "Could not save. Apply the latest database update first."));
    }
  }
  useRegisterSave("online-booking", dirty, save);

  const day = (i: number, p: Partial<DayHours>) => updateHours({ ...hours, days: hours.days.map((d, j) => (j === i ? { ...d, ...p } : d)) });
  const toggle = (list: string[], id: string, set: (v: string[]) => void) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const offeredIds = typeIds.length ? typeIds : activeTypes.map((t) => t.id);
  const toggleService = (id: string) => {
    const result = nextOfferedServiceIds(activeTypes.map((t) => t.id), offeredIds, id);
    if (result.blocked) {
      setServiceNote(LAST_SERVICE_NOTE);
      return;
    }
    setServiceNote("");
    setTypeIds(result.ids);
  };
  const copy = async (text: string, msg: string) => {
    try { await navigator.clipboard.writeText(text); toast(msg); }
    catch { toast("Copy failed. Select the text and copy it manually."); }
  };
  const embed = `<iframe src="${live || "https://your-booking-link"}" title="Book a visit" style="width:100%;max-width:600px;height:760px;border:0" loading="lazy"></iframe>`;
  const setDraft = (id: string, patch: Partial<ServiceDraft>) => setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? { duration_minutes: null, booking_price_label: "", booking_description: "" }), ...patch } }));
  const setQuestion = (id: string, patch: Partial<ScreeningQuestion>) => setQuestions((rows) => rows.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  const zones = timezoneChoices(hours.tz);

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

  const previewPanel = (showFrame: boolean) => (
    <div className="book-preview-body">
      {widePreview && <div className="bold small">Live preview</div>}
      {showFrame && iframeSrc ? (
        <div className="book-phone">
          <iframe key={iframeSrc} title="Online booking preview" src={iframeSrc} />
        </div>
      ) : showFrame ? (
        <div className="small muted">The preview appears once this page can load the booking form.</div>
      ) : null}
      <div className="row wrap">
        {(live || preview) && <a className="btn" href={live || preview} target="_blank" rel="noopener">Test live preview</a>}
      </div>
      <div className="small muted">{live ? "Shows the saved booking page. Preview bookings do not save." : "Demo preview. Your live link appears once the account is connected."}</div>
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
          <details className="book-preview-fold" onToggle={(e) => setMobilePreviewOpen(e.currentTarget.open)}>
            <summary>Live preview</summary>
            {previewPanel(mobilePreviewOpen)}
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
            const lastOn = offered && offeredIds.length === 1;
            return (
              <div key={t.id} className="book-svc">
                <label className="book-svc-head check-row">
                  <input
                    type="checkbox"
                    checked={offered}
                    disabled={lastOn}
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
          {(serviceNote || (activeTypes.length > 0 && offeredIds.length === 1)) && <div className="small muted">{LAST_SERVICE_NOTE}</div>}
          <div className="book-add">
            <Field label="Add a service">
              <input className="input" value={newService} onChange={(e) => setNewService(e.target.value)} placeholder="Find a leak" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addService(); } }} />
            </Field>
            <button className="btn" type="button" disabled={adding} onClick={() => void addService()}>{adding ? "Adding..." : "+ Add service"}</button>
          </div>
        </div>

        <div className="opt-group">
          <h4>Pre-booking questions</h4>
          <div className="small muted">Yes/No questions customers answer before they pick a time. A stop answer ends the booking and shows your call-us message.</div>
          {questions.map((q, index) => (
            <div key={q.id} className="book-q">
              <Field label="Question">
                <input className="input" value={q.question} onChange={(e) => setQuestion(q.id, { question: e.target.value })} placeholder="Do you own the home?" aria-label={`Question ${index + 1}`} />
              </Field>
              <Field label="Stop booking if">
                <select className="select" value={q.stop_on ?? ""} onChange={(e) => setQuestion(q.id, { stop_on: e.target.value === "yes" || e.target.value === "no" ? e.target.value : null })} aria-label={`Stop booking if, question ${index + 1}`}>
                  <option value="">Don't stop</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </Field>
              {(q.stop_on === "yes" || q.stop_on === "no") && (
                <Field label="Call-us message">
                  <input className="input" value={q.stop_message ?? ""} onChange={(e) => setQuestion(q.id, { stop_message: e.target.value })} placeholder="Please call us so we can help right away." aria-label={`Call-us message, question ${index + 1}`} />
                </Field>
              )}
              <div><button className="btn sm danger" type="button" aria-label={`Remove question ${index + 1}`} onClick={() => setQuestions(questions.filter((row) => row.id !== q.id))}>Remove</button></div>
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
              <select className="select" value={String(hours.buffer_minutes)} onChange={(e) => updateHours({ ...hours, buffer_minutes: Number(e.target.value) || 0 })}>
                {[...new Set([...BUFFER_CHOICES, hours.buffer_minutes ?? 0])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n} min</option>)}
              </select>
            </Field>
            <Field label="Daily online booking limit">
              <input className="input" inputMode="numeric" min={1} value={dailyLimit} onChange={(e) => { const digits = e.target.value.replace(/\D/g, ""); setDailyLimit(digits === "0" ? "" : digits); }} placeholder="Unlimited" />
            </Field>
          </div>
          <div className="small muted">Leave the daily limit blank for no cap. Buffer is the gap kept between jobs on the booking calendar.</div>
        </div>

        <div className="opt-group">
          <h4>Team alerts</h4>
          <div className="small muted">Checked people get the email and push alert when a customer books online or sends a website lead. Leave all unchecked to keep the current notify email and every login on the account.</div>
          {bookableTeam.map((m) => (
            <label key={m.id} className="check-row">
              <input type="checkbox" checked={alertMemberIds.includes(m.id)} onChange={() => toggle(alertMemberIds, m.id, setAlertMemberIds)} />
              {m.name} · {m.role}
            </label>
          ))}
          {bookableTeam.length === 0 && <div className="small muted">Add people on the Team page to choose who gets booking alerts.</div>}
        </div>

        <div className="opt-group">
          <h4>Booking signal</h4>
          <div className="small muted">Optional. Quorra can email a booking signal and POST the same JSON to a public HTTPS webhook when a visit is booked, moved, or declined.</div>
          <Field label="Signal email">
            <input className="input" type="email" value={signalEmail} onChange={(e) => setSignalEmail(e.target.value)} placeholder="office@yourcompany.com" />
          </Field>
          {signalEmailError(signalEmail) && <div className="small" style={{ color: "#b42318" }}>{signalEmailError(signalEmail)}</div>}
          <Field label="Webhook URL">
            <input className="input" inputMode="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://example.com/quorra-bookings" />
          </Field>
          {webhookUrlError(webhookUrl) && <div className="small" style={{ color: "#b42318" }}>{webhookUrlError(webhookUrl)}</div>}
        </div>

        <div className="opt-group">
          <h4>Who customers can book</h4>
          <div className="small muted">Leave all unchecked to use everyone marked bookable on the Team page. Owners, managers, and technicians start as bookable.</div>
          <div className="chips wrap">
            {bookableTeam.map((m) => (
              <button key={m.id} type="button" className={`chip${memberIds.includes(m.id) ? " on" : ""}`} aria-pressed={memberIds.includes(m.id)} onClick={() => toggle(memberIds, m.id, setMemberIds)}>{m.name} · {m.role}</button>
            ))}
            {bookableTeam.length === 0 && <div className="small muted">The account owner shows here after the latest database update. Add anyone else on the Team page.</div>}
          </div>
        </div>

        <div className="opt-group">
          <h4>Booking hours</h4>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="btn sm" onClick={() => updateHours({ ...hours, days: hours.days.map((_, i) => ({ open: i >= 1 && i <= 6, start: "06:00", end: "18:00" })) })}>Mon–Sat 6 AM to 6 PM</button>
            <button type="button" className="btn sm" onClick={() => { setHours(hoursOf(business.hours)); setJobMinutesText(String(hoursOf(business.hours).job_minutes)); setHoursEdited(false); setClearHoursOverride(true); }}>Use open hours</button>
            <button type="button" className="btn sm" onClick={() => updateHours({ ...hours, days: DEFAULT_DAYS })}>Weekdays 8 to 5</button>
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
            <Field label="Visit length (minutes)">
              <input
                className="input"
                inputMode="numeric"
                value={jobMinutesText}
                onChange={(e) => { setJobMinutesText(e.target.value.replace(/\D/g, "")); markHoursEdited(); }}
                onBlur={() => { const visit = clampVisitMinutes(jobMinutesText); setJobMinutesText(String(visit)); setHours({ ...hours, job_minutes: visit }); }}
              />
            </Field>
            <Field label="Time zone">
              <select className="select" value={hours.tz} onChange={(e) => updateHours({ ...hours, tz: e.target.value })}>
                {zones.map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            </Field>
          </div>
        </div>
        <div className="small muted">Each bookable person can also have their own hours on the Team page. {bookableTeam.filter((m) => m.bookable ?? defaultBookableRole(m.role)).length} people are bookable right now.</div>
      </div>

      {widePreview && <div className="book-preview-col">{previewPanel(true)}</div>}
    </div>
  );
}
