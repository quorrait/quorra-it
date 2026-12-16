import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Spinner, useToast } from "../components/ui";
import { useData } from "../lib/app";
import { CHOICE_RESULTS, asNumber, checklistProgress, checklistProgressLabel, guidanceMessage, itemDone, itemGaps, resultAfterNumber, type ChoiceResult } from "../lib/checklist";
import { loadJobChecklist, reopenChecklist, saveChecklistItem, submitChecklist } from "../lib/checklistStore";
import { publishVisitReport } from "../lib/publishReport";
import type { JobChecklist as ChecklistRow, JobChecklistItem, JobChecklistPhoto } from "../lib/types";
import { errMsg } from "../lib/errors";
import { fmtDate, fmtTime } from "../lib/dates";
import { resizeHousePhoto } from "../lib/housePhoto";
import { JOB_PHOTO_BUCKET, jobPhotoPath } from "../lib/jobPhoto";
import { hasSupabase, supabase } from "../lib/supabase";

type SaveState = "idle" | "saving" | "saved" | "error";

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read that photo"));
    reader.readAsDataURL(blob);
  });
}

export default function JobChecklist() {
  const { id } = useParams();
  const nav = useNavigate();
  const { loading, jobs, jobTypes, checklistTemplates, business, customerById, store, refresh, me, checklistReady } = useData();
  const toast = useToast();
  const [items, setItems] = useState<JobChecklistItem[]>([]);
  const [photos, setPhotos] = useState<JobChecklistPhoto[]>([]);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [checklist, setChecklist] = useState<ChecklistRow | null>(null);
  const [status, setStatus] = useState<"open" | "submitted" | "none">("none");
  const [submitted, setSubmitted] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [ready, setReady] = useState(false);
  const [missing, setMissing] = useState(false);
  const notes = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const latest = useRef(items);
  latest.current = items;
  const job = jobs.find((j) => j.id === id);
  const typeName = jobTypes.find((t) => t.id === job?.job_type_id)?.name;
  const locked = status === "submitted";
  const canReopen = me.isOwner || me.role === "Owner" || me.role === "Manager";

  useEffect(() => {
    if (!job) return;
    let live = true;
    setReady(false);
    void loadJobChecklist(store, job.id).then(async (loaded) => {
      if (!live) return;
      setChecklist(loaded.checklist);
      setItems(loaded.items);
      setPhotos(loaded.photos);
      setStatus(loaded.checklist?.status ?? "none");
      setSubmitted(loaded.checklist?.submitted_at ? `${loaded.checklist.submitted_name || "Someone"} · ${fmtDate(loaded.checklist.submitted_at)} ${fmtTime(loaded.checklist.submitted_at)}` : "");
      setMissing(!loaded.checklist);
      const urls: Record<string, string> = {};
      for (const photo of loaded.photos) {
        if (photo.storage_path.startsWith("data:")) urls[photo.id] = photo.storage_path;
        else if (supabase) {
          const signed = await supabase.storage.from(JOB_PHOTO_BUCKET).createSignedUrl(photo.storage_path, 60 * 60);
          if (signed.data?.signedUrl) urls[photo.id] = signed.data.signedUrl;
        }
      }
      if (live) { setPreview(urls); setReady(true); }
    }).catch((e) => { if (live) { setReady(true); toast(errMsg(e, "Could not open the checklist")); } });
    return () => { live = false; };
    // Reload when the job id changes, not on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job?.id, store]);

  const groups = useMemo(() => {
    const out: { section: string; items: JobChecklistItem[] }[] = [];
    for (const item of items) {
      const section = (item.section ?? "").trim();
      const last = out[out.length - 1];
      if (last && last.section === section) last.items.push(item);
      else out.push({ section, items: [item] });
    }
    return out;
  }, [items]);

  const progress = checklistProgress(items.map((item) => ({ done: itemDone(item, photos.filter((p) => p.item_id === item.id).length) })));

  async function persist(next: JobChecklistItem): Promise<boolean> {
    setSaveState("saving");
    try {
      await saveChecklistItem(store, next);
      setSaveState("saved");
      return true;
    } catch {
      try {
        await saveChecklistItem(store, next);
        setSaveState("saved");
        return true;
      } catch (e) {
        setSaveState("error");
        toast(errMsg(e, "Not saved. Check the connection and try again."));
        return false;
      }
    }
  }

  function updateItem(item: JobChecklistItem, patch: Partial<JobChecklistItem>, wait = false) {
    if (locked) return;
    const next = { ...item, ...patch };
    if (next.kind === "number") next.result = resultAfterNumber(next.number_value, next.attention_above, next.result);
    setItems((rows) => rows.map((row) => row.id === item.id ? next : row));
    clearTimeout(notes.current[item.id]);
    if (wait) {
      notes.current[item.id] = setTimeout(() => {
        const current = latest.current.find((row) => row.id === item.id);
        if (current) void persist(current);
      }, 500);
      return;
    }
    void persist(next);
  }

  async function addPhoto(item: JobChecklistItem, file: File) {
    if (locked) return;
    setSaveState("saving");
    try {
      const photo = await resizeHousePhoto(file);
      const photoId = crypto.randomUUID();
      if (!hasSupabase || !supabase) {
        const dataUrl = await blobToDataUrl(photo.blob);
        const row = await store.saveRow("job_checklist_photos", { id: photoId, item_id: item.id, storage_path: dataUrl });
        setPhotos((rows) => [...rows, row]);
        setPreview((map) => ({ ...map, [row.id]: dataUrl }));
      } else {
        const owner = await supabase.from("business").select("owner_id").maybeSingle();
        if (owner.error) throw owner.error;
        const ownerId = typeof owner.data?.owner_id === "string" ? owner.data.owner_id : "";
        if (!ownerId) throw new Error("Could not find this business");
        const path = jobPhotoPath(ownerId, item.id, photoId);
        const up = await supabase.storage.from(JOB_PHOTO_BUCKET).upload(path, photo.blob, { contentType: "image/jpeg", upsert: false });
        if (up.error) throw up.error;
        const inserted = await supabase.from("job_checklist_photos").insert({ id: photoId, owner_id: ownerId, item_id: item.id, storage_path: path }).select().single();
        if (inserted.error) throw inserted.error;
        const signed = await supabase.storage.from(JOB_PHOTO_BUCKET).createSignedUrl(path, 60 * 60);
        setPhotos((rows) => [...rows, inserted.data as JobChecklistPhoto]);
        if (signed.data?.signedUrl) setPreview((map) => ({ ...map, [photoId]: signed.data!.signedUrl }));
      }
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      toast(errMsg(e, "Could not save the photo"));
    }
  }

  async function removePhoto(photo: JobChecklistPhoto) {
    if (locked) return;
    try {
      if (hasSupabase && supabase && !photo.storage_path.startsWith("data:")) {
        await supabase.storage.from(JOB_PHOTO_BUCKET).remove([photo.storage_path]);
        const { error } = await supabase.from("job_checklist_photos").delete().eq("id", photo.id);
        if (error) throw error;
      } else {
        await store.deleteRow("job_checklist_photos", photo.id);
      }
      setPhotos((rows) => rows.filter((p) => p.id !== photo.id));
    } catch (e) {
      toast(errMsg(e, "Could not remove the photo"));
    }
  }

  async function submit() {
    const pending = latest.current.filter((item) => notes.current[item.id]);
    for (const item of pending) {
      clearTimeout(notes.current[item.id]);
      delete notes.current[item.id];
      if (!(await persist(item))) return;
    }
    const current = latest.current;
    const first = current.find((item) => !itemDone(item, photos.filter((p) => p.item_id === item.id).length));
    if (first) {
      const gap = itemGaps(first, photos.filter((p) => p.item_id === first.id).length)[0];
      toast(`${first.label}: ${gap}`);
      return;
    }
    if (saveState === "error") return toast("A change is not saved yet");
    try {
      await submitChecklist(store, job!.id, me.name);
      const row = checklist;
      if (row) {
        const tpl = checklistTemplates.find((t) => t.id === row.template_id);
        const typeNameNow = jobTypes.find((t) => t.id === job?.job_type_id)?.name ?? tpl?.name ?? "Report Card";
        let pdfNote = "";
        try {
          await publishVisitReport({
            store, business, job: job!, customer: customerById(job!.customer_id), checklist: { ...row, status: "submitted" },
            templateName: tpl?.name || typeNameNow, templateTitle: tpl?.report_title, items: latest.current, photos, photoData: preview,
          });
        } catch (e) {
          pdfNote = ` ${errMsg(e, "The PDF could not be attached.")}`;
        }
        await refresh();
        toast(`Checklist submitted.${pdfNote}`);
        nav(`/jobs/${job!.id}`);
        return;
      }
      await refresh();
      toast("Checklist submitted");
      nav(`/jobs/${job!.id}`);
    } catch (e) {
      toast(errMsg(e, "Could not submit"));
    }
  }

  async function reopen() {
    try {
      await reopenChecklist(store, job!.id);
      await refresh();
      setStatus("open");
      setSubmitted("");
      toast("Checklist reopened");
    } catch (e) {
      toast(errMsg(e, "Could not reopen"));
    }
  }

  if (loading || (job && !ready)) return <Spinner />;
  if (!job) return <div className="empty">Job not found. <Link to="/jobs" style={{ color: "var(--brand)" }}>Back to jobs</Link></div>;

  const saveLabel = saveState === "saving" ? "Saving..." : saveState === "error" ? "Not saved" : saveState === "saved" ? "Saved" : "";

  return (
    <div className="stack checklist-page">
      <div>
        <Link to={`/jobs/${job.id}`} className="small muted bold">← {job.title}</Link>
        <h1 className="page-title" style={{ fontSize: 24 }}>{typeName || "Visit checklist"}</h1>
        <p className="page-sub">{checklistProgressLabel(progress.done, progress.total)}{saveLabel ? ` · ${saveLabel}` : ""}</p>
        <div className="progress-line" aria-hidden="true"><span style={{ width: progress.total ? `${Math.round((progress.done / progress.total) * 100)}%` : "0%" }} /></div>
      </div>

      {!checklistReady && <div className="notice">The checklist is available after the latest database update is applied.</div>}
      {missing && <div className="notice">This job has no checklist. Pick a job type that has one, or add items in Settings.</div>}
      {locked && <div className="notice">Submitted{submitted ? ` · ${submitted}` : ""}. The answers are locked.</div>}
      {locked && canReopen && <button className="btn block" type="button" onClick={() => void reopen()}>Reopen checklist</button>}

      {groups.map((group) => (
        <section key={group.section || "none"} className="stack">
          {group.section && <div className="check-section">{group.section}</div>}
          {group.items.map((item) => {
            const itemPhotos = photos.filter((p) => p.item_id === item.id);
            const gaps = itemGaps(item, itemPhotos.length);
            const guide = item.kind === "number" ? guidanceMessage(item.number_value, item.guidance_above, item.guidance_text) : null;
            return (
              <div key={item.id} className="check-item">
                <div className="bold" style={{ fontSize: 18 }}>{item.label}</div>
                {item.kind === "number" && (
                  <label className="stack" style={{ gap: 6 }}>
                    <span className="small muted">{item.unit || "Number"}</span>
                    <input
                      className="input num-input"
                      inputMode="decimal"
                      disabled={locked}
                      value={item.number_value ?? ""}
                      onChange={(e) => updateItem(item, { number_value: e.target.value === "" ? null : e.target.value }, true)}
                    />
                  </label>
                )}
                {guide && <div className="notice warn">{guide}</div>}
                <div className="choice-stack" role="radiogroup" aria-label={item.label}>
                  {CHOICE_RESULTS.map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      role="radio"
                      aria-checked={item.result === choice}
                      disabled={locked}
                      className={`${item.result === choice ? "on" : ""} ${choice === "Checked - Needs attention" ? "warn" : ""}`}
                      onClick={() => updateItem(item, { result: choice as ChoiceResult })}
                    >{choice}</button>
                  ))}
                </div>
                <label className="stack" style={{ gap: 6 }}>
                  <span className="small muted">{item.result === "N/A - not accessible" ? "Reason" : "Note"}</span>
                  <textarea className="textarea" rows={2} disabled={locked} value={item.note ?? ""} placeholder={item.result === "N/A - not accessible" ? "Why it could not be checked" : "Optional, unless this answer asks for one"} onChange={(e) => updateItem(item, { note: e.target.value }, true)} />
                </label>
                <div className="row wrap">
                  {itemPhotos.map((photo) => (
                    <div key={photo.id} className="check-photo">
                      {preview[photo.id] && <img src={preview[photo.id]} alt="" />}
                      {!locked && <button type="button" className="btn sm danger" onClick={() => void removePhoto(photo)}>Remove</button>}
                    </div>
                  ))}
                  {!locked && (
                    <label className="btn" style={{ minHeight: 52 }}>
                      Add photo
                      <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void addPhoto(item, file); }} />
                    </label>
                  )}
                </div>
                {!locked && gaps.length > 0 && item.result && <div className="small" style={{ color: "var(--warn, #b45309)" }}>{gaps.join(" · ")}</div>}
              </div>
            );
          })}
        </section>
      ))}

      {!locked && items.length > 0 && (
        <button className="btn good block" style={{ minHeight: 56 }} type="button" disabled={progress.done !== progress.total || saveState === "saving"} onClick={() => void submit()}>
          Submit checklist
        </button>
      )}
    </div>
  );
}
