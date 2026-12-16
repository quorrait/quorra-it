import { hasSupabase, supabase } from "./supabase";
import type { Store } from "./store";
import type { JobChecklist, JobChecklistItem, JobChecklistPhoto } from "./types";
import { snapshotPlan } from "./checklist";

function missingRpc(error: { code?: string; message?: string }): boolean {
  const code = error.code ?? "";
  const message = error.message ?? "";
  return code === "PGRST202" || code === "42883" || /could not find the function|does not exist/i.test(message);
}

/** Copy the job type's checklist onto the job when the visit has not been started. */
export async function ensureChecklist(store: Store, jobId: string, refresh = false): Promise<void> {
  if (hasSupabase && supabase) {
    const { error } = await supabase.rpc("ensure_job_checklist", { p_job_id: jobId });
    if (error && !missingRpc(error)) throw error;
    return;
  }
  await ensureDemoChecklist(store, jobId, refresh);
}

async function ensureDemoChecklist(store: Store, jobId: string, refresh: boolean): Promise<void> {
  const [jobs, templates, lists, answers, photos, allTemplateItems] = await Promise.all([
    store.listJobs(),
    store.listRows("checklist_templates"),
    store.listRows("job_checklists"),
    store.listRows("job_checklist_items"),
    store.listRows("job_checklist_photos"),
    store.listRows("checklist_template_items"),
  ]);
  const job = jobs.find((j) => j.id === jobId);
  if (!job?.job_type_id) return;
  const template = templates.find((t) => t.job_type_id === job.job_type_id) ?? null;
  const existing = lists.find((c) => c.job_id === jobId) ?? null;
  const mine = existing ? answers.filter((i) => i.checklist_id === existing.id) : [];
  const dirty = mine.some((i) => Boolean(i.result) || Boolean(i.note?.trim()) || i.number_value != null || photos.some((p) => p.item_id === i.id));
  const plan = snapshotPlan({
    jobStatus: job.status,
    templateId: template?.id ?? null,
    existing: existing ? { templateId: existing.template_id, status: existing.status, dirty } : null,
    refresh,
  });
  if ((plan === "keep" || plan === "none") && existing && template && existing.template_id === template.id && existing.required !== template.required && existing.status !== "submitted") {
    await store.saveRow("job_checklists", { ...existing, required: template.required });
  }
  if (plan !== "create" && plan !== "replace") return;
  if (!template) return;
  if (existing && plan === "replace") {
    for (const item of mine) {
      for (const photo of photos.filter((p) => p.item_id === item.id)) await store.deleteRow("job_checklist_photos", photo.id);
      await store.deleteRow("job_checklist_items", item.id);
    }
    await store.deleteRow("job_checklists", existing.id);
  }
  const templateItems = allTemplateItems.filter((i) => i.template_id === template.id);
  const saved = await store.saveRow("job_checklists", {
    job_id: jobId,
    template_id: template.id,
    required: template.required,
    item_count: templateItems.length,
    status: "open",
    submitted_at: null,
    submitted_name: "",
  });
  for (const item of templateItems.sort((a, b) => a.sort_order - b.sort_order)) {
    await store.saveRow("job_checklist_items", {
      checklist_id: saved.id,
      template_item_id: item.id,
      label: item.label,
      section: item.section ?? "",
      sort_order: item.sort_order,
      kind: item.kind,
      unit: item.unit ?? "",
      attention_above: item.attention_above,
      guidance_above: item.guidance_above,
      guidance_text: item.guidance_text ?? "",
      result: null,
      number_value: null,
      note: "",
    });
  }
}

export async function loadJobChecklist(store: Store, jobId: string): Promise<{ checklist: JobChecklist | null; items: JobChecklistItem[]; photos: JobChecklistPhoto[] }> {
  await ensureChecklist(store, jobId, false);
  const [lists, allItems, allPhotos] = await Promise.all([
    store.listRows("job_checklists"),
    store.listRows("job_checklist_items"),
    store.listRows("job_checklist_photos"),
  ]);
  const checklist = lists.find((c) => c.job_id === jobId) ?? null;
  if (!checklist) return { checklist: null, items: [], photos: [] };
  const items = allItems.filter((i) => i.checklist_id === checklist.id).sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label));
  const ids = new Set(items.map((i) => i.id));
  const photos = allPhotos.filter((p) => ids.has(p.item_id));
  return { checklist, items, photos };
}

export async function saveChecklistItem(store: Store, item: JobChecklistItem): Promise<void> {
  if (hasSupabase && supabase) {
    const { error } = await supabase.from("job_checklist_items").update({
      result: item.result,
      number_value: item.number_value,
      note: item.note,
    }).eq("id", item.id);
    if (error) throw error;
    return;
  }
  await store.saveRow("job_checklist_items", item);
}

export async function submitChecklist(store: Store, jobId: string, name: string): Promise<void> {
  if (hasSupabase && supabase) {
    const { error } = await supabase.rpc("submit_job_checklist", { p_job_id: jobId });
    if (error) throw error;
    return;
  }
  const lists = await store.listRows("job_checklists");
  const checklist = lists.find((c) => c.job_id === jobId);
  if (!checklist) throw new Error("checklist not found");
  await store.saveRow("job_checklists", {
    ...checklist,
    status: "submitted",
    submitted_at: new Date().toISOString(),
    submitted_name: name || "Owner",
  });
}

export async function reopenChecklist(store: Store, jobId: string): Promise<void> {
  if (hasSupabase && supabase) {
    const { error } = await supabase.rpc("reopen_job_checklist", { p_job_id: jobId });
    if (error) throw error;
    return;
  }
  const lists = await store.listRows("job_checklists");
  const checklist = lists.find((c) => c.job_id === jobId);
  if (!checklist) throw new Error("checklist not found");
  await store.saveRow("job_checklists", { ...checklist, status: "open", submitted_at: null, submitted_name: "" });
}
