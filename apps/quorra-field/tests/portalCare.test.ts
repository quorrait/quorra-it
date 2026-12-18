import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assemblePortalCheckups, checkupInstant, reportFilePath, type PortalJob, type PortalReportRow } from "../supabase/functions/_shared/portalCheckups.ts";
import { buildVisitReportPdf, formatReportDate, statusColor, visitPdfModel } from "../supabase/functions/_shared/visitReportPdf.ts";

const visitType = "type-yearly";

function job(partial: Partial<PortalJob> & Pick<PortalJob, "id" | "status">): PortalJob {
  return {
    title: partial.title ?? "Care Plan - Yearly Visit",
    job_type_id: partial.job_type_id ?? visitType,
    start_at: partial.start_at ?? null,
    end_at: partial.end_at ?? null,
    arrived_at: partial.arrived_at ?? null,
    created_at: partial.created_at ?? "2024-01-01T00:00:00.000Z",
    ...partial,
  };
}

function report(partial: Partial<PortalReportRow> & Pick<PortalReportRow, "id" | "job_id">): PortalReportRow {
  return {
    title: partial.title ?? "Whole-Home Plumbing Health Report",
    created_at: partial.created_at ?? "2026-04-02T15:00:00.000Z",
    scored_at: partial.scored_at ?? null,
    storage_path: partial.storage_path ?? "",
    ...partial,
  };
}

test("a stored report path is a bucket key, and inline or parent paths are not", () => {
  assert.equal(reportFilePath("abc/def.pdf"), "abc/def.pdf");
  assert.equal(reportFilePath(" inline "), "");
  assert.equal(reportFilePath("inline:1"), "");
  assert.equal(reportFilePath("data:application/pdf;base64,QQ=="), "");
  assert.equal(reportFilePath("../other/secret.pdf"), "");
  assert.equal(reportFilePath("/abs/file.pdf"), "");
  assert.equal(reportFilePath("folder\\file.pdf"), "");
  assert.equal(reportFilePath("https://evil.example/file.pdf"), "");
});

test("date-only values stay on that calendar day", () => {
  assert.equal(checkupInstant("2026-03-01"), "2026-03-01T12:00:00.000Z");
  assert.equal(checkupInstant("not-a-date"), null);
  assert.equal(checkupInstant(""), null);
});

test("checkups are newest first and include a finished visit that has no Report Card", () => {
  const rows = assemblePortalCheckups({
    visitJobIds: ["j1", "j2"],
    visitTypeIds: [visitType],
    checklists: [{ job_id: "j1", submitted_at: "2026-03-01T17:00:00.000Z" }],
    jobs: [
      job({ id: "j1", status: "completed", end_at: "2026-03-01T18:00:00.000Z" }),
      job({ id: "j2", status: "scheduled", start_at: "2026-12-01T18:00:00.000Z" }),
      job({ id: "j3", status: "completed", job_type_id: "other", title: "Faucet", end_at: "2026-05-01T18:00:00.000Z" }),
      job({ id: "j4", status: "completed", job_type_id: "other", title: "Water heater", end_at: "2026-01-01T18:00:00.000Z" }),
      job({ id: "j5", status: "completed", end_at: "2025-11-01T18:00:00.000Z" }),
    ],
    reports: [
      report({ id: "r4", job_id: "j4", title: "Water heater report", scored_at: "2026-11-02T18:00:00.000Z", storage_path: "owner/r4.pdf" }),
      report({ id: "r5", job_id: "j5", title: "Last year", scored_at: "2025-11-02T18:00:00.000Z", created_at: "2025-11-03T18:00:00.000Z", storage_path: "inline" }),
    ],
    signedUrls: { r4: "https://files.example/r4.pdf", r5: "https://files.example/should-not-use" },
  });
  assert.deepEqual(rows.map((row) => row.id), ["r4", "j1", "r5"]);
  assert.equal(rows[0].title, "Water heater report");
  assert.equal(rows[0].done_at, "2026-11-02T18:00:00.000Z");
  assert.equal(rows[0].report_id, "r4");
  assert.equal(rows[0].url, "https://files.example/r4.pdf");
  assert.equal(rows[1].title, "Care Plan - Yearly Visit");
  assert.equal(rows[1].done_at, "2026-03-01T17:00:00.000Z");
  assert.equal(rows[1].report_id, null);
  assert.equal(rows[1].url, "");
  assert.equal(rows[2].done_at, "2025-11-02T18:00:00.000Z");
  assert.equal(rows[2].url, "");
});

test("a scheduled visit is hidden until it is completed or has a Report Card", () => {
  const rows = assemblePortalCheckups({
    visitJobIds: ["later"],
    visitTypeIds: [],
    jobs: [job({ id: "later", status: "scheduled", title: "Not yet" })],
    reports: [],
    checklists: [],
  });
  assert.deepEqual(rows, []);
});

test("the report date uses Pacific time so an evening visit stays on the day it was done", () => {
  assert.equal(formatReportDate("2026-06-16T06:30:00.000Z"), "June 15, 2026");
  assert.equal(formatReportDate("2026-03-01"), "March 1, 2026");
  assert.equal(formatReportDate(null), "");
});

test("a snapshot with no stored file still becomes a PDF the customer can open", () => {
  const model = visitPdfModel({
    businessName: "Summit Home Services",
    phone: "(916) 555-0100",
    email: "office@summithome.example",
    customerName: "Dana Whitfield",
    address: "10 Oak St",
    fallbackTitle: "Report Card",
    doneAt: "2026-06-16T06:30:00.000Z",
    accent: "#0F2742",
    snapshot: {
      title: "Whole-Home Plumbing Health Report",
      scored_at: "2026-06-16T06:30:00.000Z",
      summary: "2 scored items: 1 passed, 1 needs attention.",
      score: { percent: 50 },
      prior: { score_percent: 80 },
      next_steps: [{ label: "Main shutoff (house)", note: "Replace" }],
      items: [
        { section: "Water supply", label: "Pressure", result: "Checked - Needs attention", number_value: "90", unit: "PSI", note: "High", prior_result: "Checked - Good", changed: true },
        { section: "Water supply", label: "Main shutoff valve", result: "Checked - Good" },
        { section: "Water supply", label: "Crawlspace", result: "N/A - not accessible" },
      ],
    },
  });
  assert.equal(model.when, "Done June 15, 2026");
  assert.equal(model.score, "Score 50%");
  assert.match(model.prior, /80%/);
  assert.equal(model.items[0].detail.includes("90 PSI"), true);
  assert.equal(model.items[0].prior, "Changed from last year: Checked - Good");
  assert.equal(model.items[0].priorAttention, true);
  const bytes = buildVisitReportPdf(model);
  const text = new TextDecoder().decode(bytes);
  assert.equal(text.startsWith("%PDF-1.4"), true);
  assert.match(text, /Whole-Home Plumbing Health Report/);
  assert.match(text, /Main shutoff \\\(house\\\)/);
  assert.match(text, /Dana Whitfield/);
  assert.match(text, /%%EOF/);
  const start = text.match(/startxref\n(\d+)/);
  assert.ok(start);
  assert.equal(text.slice(Number(start[1]), Number(start[1]) + 4), "xref");
  assert.equal(text.match(/\/Type \/Page /g)?.length, 1);
  assert.match(text, coloredStatus("Checked - Needs attention", statusColor("Checked - Needs attention")));
  assert.match(text, coloredStatus("Checked - Good", statusColor("Checked - Good")));
  assert.match(text, coloredStatus("N/A - not accessible", statusColor("N/A - not accessible")));
  const good = statusColor("Checked - Good");
  const attention = statusColor("Checked - Needs attention");
  assert.ok(good[1] > good[0] && good[1] > good[2], "good status is green");
  assert.ok(attention[0] > attention[1] && attention[0] > 0.6, "needs attention is the amber-red used on the office Report Card");
});

function coloredStatus(label: string, color: [number, number, number]): RegExp {
  const rg = color.map((n) => n.toFixed(3)).join(" ");
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${rg} rg\\nBT\\n/F2 10 Tf\\n1 0 0 1 [\\d.]+ [\\d.-]+ Tm\\n\\(${escaped}\\) Tj`);
}

test("a long visit breaks onto a second page", () => {
  const items = Array.from({ length: 40 }, (_, i) => ({
    section: i % 5 === 0 ? `Section ${i}` : "",
    label: `Item ${i} with a long label that has to wrap on the page`,
    result: "Checked - Good",
    detail: "Noted during the visit and kept so the line is long enough to wrap more than once on a letter page.",
  }));
  const bytes = buildVisitReportPdf({
    businessName: "Summit Home Services",
    contact: "(916) 555-0100",
    customerName: "Dana Whitfield",
    address: "10 Oak St",
    title: "Whole-Home Plumbing Health Report",
    when: "Done June 15, 2026",
    score: "Score 90%",
    summary: "A full visit.",
    prior: "",
    steps: [],
    items,
    accent: "#0F2742",
  });
  const text = new TextDecoder().decode(bytes);
  assert.ok((text.match(/\/Type \/Page /g) ?? []).length >= 2);
  assert.match(text, /2 of /);
});

test("the portal Care Plan menu is collapsed and lists checkup dates with Open PDF", () => {
  const portal = readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/portal.html", import.meta.url), "utf8");
  assert.match(portal, /<details class="card care" id="care-plan">/);
  assert.doesNotMatch(portal, /<details class="card care"[^>]*\sopen/);
  assert.match(portal, /Open PDF/);
  assert.match(portal, /No checkups yet/);
  assert.match(portal, /Report Card not ready/);
  assert.match(portal, /portal-report\?t=/);
  assert.match(portal, /Done /);
  assert.doesNotMatch(portal, /<h2>Report Cards<\/h2>/);
  assert.match(html, /details\.care summary/);
  assert.match(html, /\.chev/);
  assert.match(html, /max-width: 480px/);
});

test("portal-view returns checkups and portal-report opens a PDF with the customer token", () => {
  const view = readFileSync(new URL("../supabase/functions/portal-view/index.ts", import.meta.url), "utf8");
  const report = readFileSync(new URL("../supabase/functions/portal-report/index.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");
  assert.match(view, /assemblePortalCheckups/);
  assert.match(view, /membership_visits/);
  assert.match(view, /visit_job_type_id/);
  assert.match(view, /checkups/);
  assert.match(view, /\.eq\("customer_id", customerId\)/);
  assert.match(report, /portal_token/);
  assert.match(report, /\.eq\("customer_id", cust\.id\)/);
  assert.match(report, /application\/pdf/);
  assert.match(report, /buildVisitReportPdf/);
  assert.doesNotMatch(report, /service_role/);
  assert.match(config, /\[functions\.portal-report\]\s+verify_jwt = false/);
  assert.match(config, /\[functions\.portal-view\]\s+verify_jwt = false/);
});
