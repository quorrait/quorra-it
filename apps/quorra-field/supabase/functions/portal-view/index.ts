// Public: a customer's portal. Returns their quotes, invoices, and Care Plan checkups by the customer's unguessable link token.
// Deploy with --no-verify-jwt. portal-report must be deployed with it so Open PDF works when the file was not stored.
import { publicBrand } from "../_shared/brandAccent.ts";
import { portalMembershipPayload } from "../_shared/membership.ts";
import { readOfferedPlanIds } from "../_shared/offeredPlans.ts";
import { featureOn } from "../_shared/plan.ts";
import { assemblePortalCheckups, reportFilePath, type PortalChecklistRow, type PortalCheckup, type PortalJob, type PortalReportRow } from "../_shared/portalCheckups.ts";
import { admin, handler, HttpError, invoiceTotalCents, json, type LineItem } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

type Db = ReturnType<typeof admin>;

function missingTable(error: { message?: string } | null, name: string): boolean {
  const message = error?.message ?? "";
  return new RegExp(name, "i").test(message) && /schema cache|does not exist|could not find/i.test(message);
}

async function signReport(db: Db, path: string): Promise<string> {
  const file = reportFilePath(path);
  if (!file) return "";
  const signed = await db.storage.from("job-reports").createSignedUrl(file, 60 * 60);
  const url = signed.data?.signedUrl ?? "";
  return /^https:\/\/\S+$/i.test(url) ? url : "";
}

type LoadedReport = PortalReportRow & { score_percent: number | null; url: string };

async function loadReports(db: Db, customerId: string): Promise<LoadedReport[]> {
  const rich = await db.from("job_reports").select("id,job_id,title,score_percent,created_at,storage_path,scored_at:snapshot->>scored_at").eq("customer_id", customerId).order("created_at", { ascending: false }).limit(100);
  const fallback = rich.error
    ? await db.from("job_reports").select("id,job_id,title,score_percent,created_at,storage_path").eq("customer_id", customerId).order("created_at", { ascending: false }).limit(100)
    : null;
  if (rich.error && fallback?.error) console.error("portal reports", rich.error.message);
  const rows = rich.error ? fallback?.data : rich.data;
  const loaded = (rows ?? []).flatMap((row) => {
    const id = typeof row.id === "string" ? row.id : "";
    const jobId = typeof row.job_id === "string" ? row.job_id : "";
    if (!id) return [];
    const scored = "scored_at" in row && typeof row.scored_at === "string" ? row.scored_at : null;
    return [{
      id,
      job_id: jobId,
      title: typeof row.title === "string" ? row.title : "",
      created_at: typeof row.created_at === "string" ? row.created_at : null,
      scored_at: scored,
      storage_path: typeof row.storage_path === "string" ? row.storage_path : "",
      score_percent: typeof row.score_percent === "number" ? row.score_percent : null,
      url: "",
    }];
  });
  await Promise.all(loaded.map(async (report) => {
    try {
      report.url = await signReport(db, report.storage_path);
    } catch (e) {
      console.error("portal report url", e);
    }
  }));
  return loaded;
}

async function loadJobs(db: Db, customerId: string, ids: string[], typeIds: string[]): Promise<PortalJob[]> {
  const cols = "id,title,status,job_type_id,start_at,end_at,arrived_at,created_at";
  const plain = "id,title,status,job_type_id,start_at,end_at,created_at";
  const byId = ids.length ? await db.from("jobs").select(cols).eq("customer_id", customerId).in("id", ids) : { data: [] as Record<string, unknown>[], error: null };
  const idRows = byId.error
    ? await db.from("jobs").select(plain).eq("customer_id", customerId).in("id", ids)
    : byId;
  if (byId.error && idRows.error) console.error("portal jobs", byId.error.message);
  const byType = typeIds.length ? await db.from("jobs").select(cols).eq("customer_id", customerId).eq("status", "completed").in("job_type_id", typeIds) : { data: [] as Record<string, unknown>[], error: null };
  const typeRows = byType.error
    ? await db.from("jobs").select(plain).eq("customer_id", customerId).eq("status", "completed").in("job_type_id", typeIds)
    : byType;
  if (byType.error && typeRows.error) console.error("portal visit jobs", byType.error.message);
  const merged = new Map<string, PortalJob>();
  for (const row of [...(idRows.data ?? []), ...(typeRows.error ? [] : typeRows.data ?? [])]) {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id || merged.has(id)) continue;
    merged.set(id, {
      id,
      title: typeof row.title === "string" ? row.title : "",
      status: typeof row.status === "string" ? row.status : "",
      job_type_id: typeof row.job_type_id === "string" ? row.job_type_id : null,
      start_at: typeof row.start_at === "string" ? row.start_at : null,
      end_at: typeof row.end_at === "string" ? row.end_at : null,
      arrived_at: "arrived_at" in row && typeof row.arrived_at === "string" ? row.arrived_at : null,
      created_at: typeof row.created_at === "string" ? row.created_at : null,
    });
  }
  return [...merged.values()];
}

async function loadCheckups(db: Db, customerId: string, reports: LoadedReport[]): Promise<PortalCheckup[]> {
  const memberships = await db.from("memberships").select("id,plan_id").eq("customer_id", customerId);
  if (memberships.error) console.error("portal checkup memberships", memberships.error.message);
  const planIds = [...new Set((memberships.data ?? []).map((row) => row.plan_id).filter((id): id is string => typeof id === "string" && id.length > 0))];
  let visitTypeIds: string[] = [];
  if (planIds.length) {
    const plans = await db.from("membership_plans").select("id,visit_job_type_id").in("id", planIds);
    const fallback = plans.error ? await db.from("membership_plans").select("id").in("id", planIds) : plans;
    if (plans.error && fallback.error) console.error("portal checkup plans", plans.error.message);
    visitTypeIds = (fallback.data ?? []).map((row) => ("visit_job_type_id" in row ? row.visit_job_type_id : null)).filter((id): id is string => typeof id === "string" && id.length > 0);
  }
  const membershipIds = (memberships.data ?? []).map((row) => row.id).filter((id): id is string => typeof id === "string");
  let visitJobIds: string[] = [];
  if (membershipIds.length) {
    const visits = await db.from("membership_visits").select("job_id").in("membership_id", membershipIds);
    if (visits.error) {
      if (!missingTable(visits.error, "membership_visits")) console.error("portal visits", visits.error.message);
    } else {
      visitJobIds = (visits.data ?? []).map((row) => row.job_id).filter((id): id is string => typeof id === "string" && id.length > 0);
    }
  }
  const reportJobIds = reports.map((report) => report.job_id).filter(Boolean);
  const jobs = await loadJobs(db, customerId, [...new Set([...visitJobIds, ...reportJobIds])], visitTypeIds);
  const jobIds = jobs.map((job) => job.id);
  let checklists: PortalChecklistRow[] = [];
  if (jobIds.length) {
    const lists = await db.from("job_checklists").select("job_id,submitted_at").in("job_id", jobIds);
    if (lists.error) console.error("portal checkup lists", lists.error.message);
    else {
      checklists = (lists.data ?? []).flatMap((row) => {
        const jobId = typeof row.job_id === "string" ? row.job_id : "";
        if (!jobId) return [];
        return [{ job_id: jobId, submitted_at: typeof row.submitted_at === "string" ? row.submitted_at : null }];
      });
    }
  }
  const signedUrls: Record<string, string> = {};
  for (const report of reports) if (report.url) signedUrls[report.id] = report.url;
  return assemblePortalCheckups({ jobs, reports, checklists, visitJobIds, visitTypeIds, signedUrls });
}

handler(async (req) => {
  await rateLimit("portal-view", clientIp(req), 60, 60);
  const t = new URL(req.url).searchParams.get("t") ?? "";
  if (t.length < 16) throw new HttpError(400, "Invalid link");
  const db = admin();
  const { data: cust } = await db.from("customers").select("id,owner_id,name").eq("portal_token", t).maybeSingle();
  if (!cust) throw new HttpError(404, "This link is not valid");
  const [{ data: biz }, estResult, { data: invs }] = await Promise.all([
    db.from("business").select("name,phone,email,logo,stripe_connected,doc_settings,email_templates,lead_form").eq("owner_id", cust.owner_id).maybeSingle(),
    db.from("estimates").select("number,title,status,items,tax_rate,valid_until,public_token,offered_plan_ids").eq("customer_id", cust.id).neq("status", "draft").order("created_at", { ascending: false }),
    db.from("invoices").select("id,number,status,items,tax_rate,issued_at,due_at").eq("customer_id", cust.id).neq("status", "draft").order("issued_at", { ascending: false }),
  ]);
  const estFallback = estResult.error
    ? await db.from("estimates").select("number,title,status,items,tax_rate,valid_until,public_token").eq("customer_id", cust.id).neq("status", "draft").order("created_at", { ascending: false })
    : null;
  if (estResult.error && estFallback?.error) throw estResult.error;
  const ests = (estResult.error ? estFallback?.data : estResult.data) ?? [];
  const ids = (invs ?? []).map((i) => i.id);
  const { data: pays } = ids.length ? await db.from("payments").select("invoice_id,amount_cents,paid_at,method").in("invoice_id", ids).order("paid_at", { ascending: true }) : { data: [] as { invoice_id: string; amount_cents: number; paid_at: string; method: string }[] };
  const paidBy = new Map<string, number>();
  const payList = new Map<string, { amount_cents: number; date: string; method: string }[]>();
  for (const p of pays ?? []) {
    paidBy.set(p.invoice_id, (paidBy.get(p.invoice_id) ?? 0) + p.amount_cents);
    payList.set(p.invoice_id, [...(payList.get(p.invoice_id) ?? []), { amount_cents: p.amount_cents, date: p.paid_at, method: p.method }]);
  }
  const showItems = (biz?.doc_settings as { portal_items?: boolean } | null)?.portal_items !== false;
  const brand = publicBrand(biz ?? {});
  const allowed = await featureOn(cust.owner_id, "memberships");
  // Plans include monthly_intro_price_cents, monthly_intro_months, and yearly_intro_price_cents when the contractor set them.
  const memberships = await portalMembershipPayload(db, cust.owner_id, cust.id, Boolean(biz?.stripe_connected), allowed);
  let reportRows: LoadedReport[] = [];
  let checkups: PortalCheckup[] = [];
  try {
    reportRows = await loadReports(db, cust.id);
  } catch (e) {
    console.error("portal reports", e);
  }
  try {
    checkups = await loadCheckups(db, cust.id, reportRows);
  } catch (e) {
    console.error("portal checkups", e);
    const signedUrls: Record<string, string> = {};
    for (const report of reportRows) if (report.url) signedUrls[report.id] = report.url;
    checkups = assemblePortalCheckups({ jobs: [], reports: reportRows, checklists: [], visitJobIds: [], visitTypeIds: [], signedUrls });
  }
  const reports = reportRows.slice(0, 20).map((r) => ({
    id: r.id,
    title: r.title,
    score_percent: r.score_percent,
    created_at: r.created_at,
    url: r.url,
  }));
  return json({
    customer: cust.name,
    business: {
      name: brand.name,
      phone: typeof biz?.phone === "string" ? biz.phone : "",
      email: typeof biz?.email === "string" ? biz.email : "",
      logo: brand.logo,
      accent: brand.accent,
    },
    can_pay: Boolean(biz?.stripe_connected),
    quotes: (ests ?? []).map((e) => ({ number: e.number, title: e.title, status: e.status, valid_until: e.valid_until, token: e.public_token, total_cents: invoiceTotalCents(e.items as LineItem[], Number(e.tax_rate)), offers_plans: readOfferedPlanIds("offered_plan_ids" in e ? e.offered_plan_ids : []).length > 0 })),
    membership: memberships.membership,
    plans: memberships.plans,
    can_join: memberships.can_join,
    reports,
    checkups,
    invoices: (invs ?? []).map((i) => {
      const total = invoiceTotalCents(i.items as LineItem[], Number(i.tax_rate));
      const paid = paidBy.get(i.id) ?? 0;
      return { id: i.id, number: i.number, status: i.status, issued_at: i.issued_at, due_at: i.due_at, total_cents: total, paid_cents: paid, balance_cents: Math.max(0, total - paid), payments: payList.get(i.id) ?? [], items: showItems ? (i.items as LineItem[]) : undefined };
    }),
  });
});
