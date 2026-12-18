/** Care Plan checkups for the customer portal. No database calls. */

export interface PortalJob {
  id: string;
  title: string;
  status: string;
  job_type_id: string | null;
  start_at: string | null;
  end_at: string | null;
  arrived_at: string | null;
  created_at: string | null;
}

export interface PortalReportRow {
  id: string;
  job_id: string;
  title: string;
  created_at: string | null;
  /** When the visit was scored. Prefer this over the row's created_at. */
  scored_at: string | null;
  storage_path: string;
}

export interface PortalChecklistRow {
  job_id: string;
  submitted_at: string | null;
}

export interface PortalCheckup {
  id: string;
  title: string;
  /** ISO time the checkup was done, or null when no date was stored. */
  done_at: string | null;
  /** Set when a Report Card row exists, even if the PDF file was not saved. */
  report_id: string | null;
  /** Short-lived signed URL of a stored PDF. Empty when the file is not in storage. */
  url: string;
}

/** A stored Report Card path. Rejects inline placeholders and anything that is not a bucket key. */
export function reportFilePath(path: unknown): string {
  if (typeof path !== "string") return "";
  const text = path.trim();
  if (!text || text.length > 500) return "";
  if (text === "inline" || text.startsWith("inline") || text.startsWith("data:")) return "";
  if (text.includes("..") || text.startsWith("/") || text.includes("\\") || text.includes("?")) return "";
  if (!/^[A-Za-z0-9/_\-.]+$/.test(text)) return "";
  return text;
}

/** A date the portal can show. Date-only values stay on that calendar day in US timezones. */
export function checkupInstant(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  const d = new Date(raw.length === 10 ? `${raw}T12:00:00Z` : raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function firstInstant(values: unknown[]): string | null {
  for (const value of values) {
    const instant = checkupInstant(value);
    if (instant) return instant;
  }
  return null;
}

function httpsUrl(value: string | undefined): string {
  if (!value || !/^https:\/\/\S+$/i.test(value)) return "";
  return value;
}

function titleOf(report: PortalReportRow | null, job: PortalJob | null): string {
  const raw = (report?.title || job?.title || "").trim();
  return (raw || "Checkup").slice(0, 120);
}

function latestSubmitted(lists: readonly PortalChecklistRow[], jobId: string): string | null {
  let best: string | null = null;
  for (const row of lists) {
    if (row.job_id !== jobId || !row.submitted_at) continue;
    if (!best || row.submitted_at > best) best = row.submitted_at;
  }
  return best;
}

/**
 * Completed Care Plan visits, newest first, plus any Report Card even when the job was not tagged as a visit.
 * A finished visit with no Report Card is included so the date still shows.
 * A visit that is not completed, and has no Report Card, is left out.
 */
export function assemblePortalCheckups(input: {
  jobs: readonly PortalJob[];
  reports: readonly PortalReportRow[];
  checklists: readonly PortalChecklistRow[];
  visitJobIds: readonly string[];
  visitTypeIds: readonly string[];
  signedUrls?: Readonly<Record<string, string>>;
}): PortalCheckup[] {
  const jobsById = new Map(input.jobs.map((job) => [job.id, job]));
  const visitJobs = new Set(input.visitJobIds.filter(Boolean));
  const visitTypes = new Set(input.visitTypeIds.filter(Boolean));
  const signed = input.signedUrls ?? {};
  const rows: PortalCheckup[] = [];
  const reportedJobs = new Set<string>();

  for (const report of input.reports) {
    if (!report.id) continue;
    const job = jobsById.get(report.job_id) ?? null;
    if (report.job_id) reportedJobs.add(report.job_id);
    const file = reportFilePath(report.storage_path);
    rows.push({
      id: report.id,
      title: titleOf(report, job),
      done_at: firstInstant([
        report.scored_at,
        report.created_at,
        job ? latestSubmitted(input.checklists, job.id) : null,
        job?.end_at,
        job?.arrived_at,
        job?.start_at,
        job?.created_at,
      ]),
      report_id: report.id,
      url: file ? httpsUrl(signed[report.id]) : "",
    });
  }

  for (const job of input.jobs) {
    if (reportedJobs.has(job.id)) continue;
    const isVisit = visitJobs.has(job.id) || (job.job_type_id != null && visitTypes.has(job.job_type_id));
    if (!isVisit || job.status !== "completed") continue;
    rows.push({
      id: job.id,
      title: titleOf(null, job),
      done_at: firstInstant([
        latestSubmitted(input.checklists, job.id),
        job.end_at,
        job.arrived_at,
        job.start_at,
        job.created_at,
      ]),
      report_id: null,
      url: "",
    });
  }

  rows.sort((a, b) => {
    const ad = a.done_at ?? "";
    const bd = b.done_at ?? "";
    if (ad !== bd) return ad < bd ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });
  return rows;
}
