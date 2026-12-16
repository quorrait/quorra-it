import { asNumber } from "./checklist";
import { buildSnapshot, reportTitle, type PriorItem, type ReportSnapshot, type ScoredItem } from "./healthReport";
import { buildHealthReportPdf } from "./healthReportPdf";
import { hasSupabase, supabase } from "./supabase";
import type { Store } from "./store";
import type { Business, Customer, Job, JobChecklist, JobChecklistItem, JobChecklistPhoto, JobReport } from "./types";

const BUCKET = "job-reports";

export async function publishVisitReport(input: {
  store: Store;
  business: Business;
  job: Job;
  customer?: Customer;
  checklist: JobChecklist;
  templateName: string;
  templateTitle?: string;
  items: JobChecklistItem[];
  photos: JobChecklistPhoto[];
  photoData: Record<string, string>;
}): Promise<JobReport> {
  const scored: ScoredItem[] = input.items.map((item) => ({
    label: item.label,
    section: item.section ?? "",
    kind: item.kind,
    unit: item.unit ?? "",
    result: item.result,
    number_value: asNumber(item.number_value),
    note: item.note ?? "",
    photo_paths: input.photos.filter((p) => p.item_id === item.id).map((p) => p.storage_path),
  }));
  const reports = await input.store.listRows("job_reports");
  const priorRow = reports
    .filter((r) => r.customer_id === input.job.customer_id && r.template_id && r.template_id === input.checklist.template_id && r.checklist_id !== input.checklist.id)
    .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")))[0];
  const priorItems = ((priorRow?.snapshot?.items ?? []) as PriorItem[]);
  const snapshot = buildSnapshot({
    title: reportTitle(input.templateTitle, input.templateName),
    scoredAt: new Date().toISOString(),
    items: scored,
    prior: priorRow ? { score_percent: priorRow.score_percent, created_at: priorRow.created_at ?? snapshotTime(priorRow), items: priorItems } : null,
  });
  const photoMap: Record<string, string> = {};
  for (const item of scored) {
    for (const path of item.photo_paths) {
      const shot = input.photos.find((p) => p.storage_path === path);
      if (shot && input.photoData[shot.id]) photoMap[path] = input.photoData[shot.id];
      else if (path.startsWith("data:")) photoMap[path] = path;
    }
  }
  const pdf = buildHealthReportPdf({
    business: input.business,
    customerName: input.customer?.name ?? "",
    address: input.job.address || input.customer?.address,
    snapshot,
    photos: photoMap,
  });
  const existing = reports.find((r) => r.checklist_id === input.checklist.id);
  const id = existing?.id ?? crypto.randomUUID();
  let storagePath = existing?.storage_path && existing.storage_path !== "inline" ? existing.storage_path : "";
  if (hasSupabase && supabase) {
    const owner = await supabase.from("business").select("owner_id").maybeSingle();
    const ownerId = typeof owner.data?.owner_id === "string" ? owner.data.owner_id : "";
    if (!ownerId) throw new Error("Could not find this business");
    const pdfPath = `${ownerId.toLowerCase()}/${id}.pdf`;
    try {
      const bytes = pdf.output("blob");
      const up = await supabase.storage.from(BUCKET).upload(pdfPath, bytes, { contentType: "application/pdf", upsert: true });
      if (up.error) throw up.error;
      storagePath = pdfPath;
    } catch {
      // The score row still has to be saved. The PDF can be rebuilt from the snapshot.
      storagePath = existing?.storage_path && existing.storage_path !== "inline" ? existing.storage_path : "";
    }
    const row = {
      id,
      owner_id: ownerId,
      job_id: input.job.id,
      customer_id: input.job.customer_id,
      checklist_id: input.checklist.id,
      template_id: input.checklist.template_id,
      title: snapshot.title,
      score_percent: snapshot.score.percent,
      pass_count: snapshot.score.pass,
      answered_count: snapshot.score.answered,
      snapshot,
      storage_path: storagePath,
    };
    const saved = existing
      ? await supabase.from("job_reports").update(row).eq("id", id).select().single()
      : await supabase.from("job_reports").insert(row).select().single();
    if (saved.error) throw saved.error;
    return saved.data as JobReport;
  }
  return input.store.saveRow("job_reports", {
    id,
    job_id: input.job.id,
    customer_id: input.job.customer_id,
    checklist_id: input.checklist.id,
    template_id: input.checklist.template_id,
    title: snapshot.title,
    score_percent: snapshot.score.percent,
    pass_count: snapshot.score.pass,
    answered_count: snapshot.score.answered,
    snapshot,
    storage_path: "inline",
    created_at: new Date().toISOString(),
  });
}

function snapshotTime(row: JobReport): string {
  const at = row.snapshot?.scored_at;
  return typeof at === "string" ? at : new Date().toISOString();
}

export async function openReportPdf(report: JobReport, business: Business, customerName: string, address?: string): Promise<void> {
  if (hasSupabase && supabase && report.storage_path && report.storage_path !== "inline") {
    const signed = await supabase.storage.from(BUCKET).createSignedUrl(report.storage_path, 60 * 60);
    if (signed.data?.signedUrl) {
      window.open(signed.data.signedUrl, "_blank", "noopener");
      return;
    }
  }
  const snap = report.snapshot as ReportSnapshot;
  const pdf = buildHealthReportPdf({ business, customerName, address, snapshot: snap });
  const url = pdf.output("bloburl");
  window.open(url, "_blank", "noopener");
}
