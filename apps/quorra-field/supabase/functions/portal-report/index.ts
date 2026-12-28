// Public: open one Report Card PDF with the customer's portal token. No staff login.
// Returns the stored file when it was saved, otherwise builds a PDF from the visit snapshot.
// Deploy with --no-verify-jwt, together with portal-view.
import { explicitAccent } from "../_shared/brandAccent.ts";
import { reportFilePath } from "../_shared/portalCheckups.ts";
import { buildVisitReportPdf, pdfDownloadName, visitPdfModel } from "../_shared/visitReportPdf.ts";
import { admin, corsHeaders, handler, HttpError } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function htmlPage(message: string, status: number): Response {
  const safe = message.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
  const body = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Report Card</title><body style="margin:0;font:16px/1.5 system-ui,sans-serif;background:#f4f6f8;color:#0f172a"><main style="max-width:32rem;margin:0 auto;padding:32px 20px"><p style="background:#fff;border:1px solid #e6eaf0;border-radius:16px;padding:20px">${safe}</p></main></body></html>`;
  return new Response(body, {
    status,
    headers: { ...corsHeaders, "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}

function pdfResponse(bytes: Uint8Array, title: string): Response {
  const name = pdfDownloadName(title);
  return new Response(bytes, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

handler(async (req) => {
  if (req.method !== "GET") return htmlPage("This link is not valid.", 405);
  try {
    await rateLimit("portal-report", clientIp(req), 60, 60);
    const url = new URL(req.url);
    const t = url.searchParams.get("t") ?? "";
    const id = url.searchParams.get("id") ?? "";
    if (t.length < 16 || !UUID.test(id)) return htmlPage("This link is not valid.", 400);
    const db = admin();
    const { data: cust } = await db.from("customers").select("id,owner_id,name,address").eq("portal_token", t).maybeSingle();
    if (!cust) return htmlPage("This link is not valid.", 404);
    const { data: report } = await db.from("job_reports").select("id,title,storage_path,snapshot,job_id,customer_id,created_at").eq("id", id).eq("customer_id", cust.id).maybeSingle();
    if (!report) return htmlPage("This Report Card could not be found.", 404);

    const stored = reportFilePath(report.storage_path);
    if (stored) {
      try {
        const got = await db.storage.from("job-reports").download(stored);
        if (!got.error && got.data) {
          const bytes = new Uint8Array(await got.data.arrayBuffer());
          if (bytes.byteLength > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
            return pdfResponse(bytes, String(report.title || "Report Card"));
          }
        }
      } catch (e) {
        console.error("portal report file", e);
      }
    }

    const snap = report.snapshot;
    if (!snap || typeof snap !== "object") return htmlPage("This Report Card does not have a PDF yet.", 404);
    const [{ data: biz }, { data: job }] = await Promise.all([
      db.from("business").select("name,phone,email,doc_settings,email_templates,lead_form").eq("owner_id", cust.owner_id).maybeSingle(),
      db.from("jobs").select("address").eq("id", report.job_id).eq("customer_id", cust.id).maybeSingle(),
    ]);
    const address = String(job?.address || cust.address || "");
    const model = visitPdfModel({
      businessName: String(biz?.name || ""),
      phone: String(biz?.phone || ""),
      email: String(biz?.email || ""),
      customerName: String(cust.name || ""),
      address,
      fallbackTitle: String(report.title || "Report Card"),
      doneAt: typeof report.created_at === "string" ? report.created_at : null,
      snapshot: snap,
      accent: explicitAccent(biz ?? {}),
    });
    return pdfResponse(buildVisitReportPdf(model), model.title);
  } catch (e) {
    if (e instanceof HttpError) return htmlPage(e.message, e.status);
    console.error("portal report", e);
    return htmlPage("Could not open this Report Card.", 500);
  }
});
