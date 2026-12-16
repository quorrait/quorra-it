import { jsPDF } from "jspdf";
import type { Business } from "./types";
import { docSettings, hexToRgb, readableOn } from "./docSettings";
import type { ReportSnapshot } from "./healthReport";

const RESULT_COLOR: Record<string, [number, number, number]> = {
  "Checked - Good": [19, 122, 60],
  "Checked - Good (with note)": [19, 122, 60],
  "Checked - Needs attention": [180, 83, 9],
  "N/A - not accessible": [90, 90, 90],
};

/** Branded visit report. Uses the same logo, accent, and header settings as invoices. */
export function buildHealthReportPdf(input: {
  business: Business;
  customerName: string;
  address?: string;
  snapshot: ReportSnapshot;
  /** storage path or data URL from the snapshot, mapped to a JPEG/PNG data URL. */
  photos?: Record<string, string>;
}): jsPDF {
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const W = 612;
  const M = 48;
  const biz = input.business;
  const snap = input.snapshot;
  const ds = docSettings(biz.doc_settings);
  const accent = hexToRgb(ds.accent);
  const ink = readableOn(accent);
  const photos = input.photos ?? {};

  pdf.setFillColor(accent[0], accent[1], accent[2]).rect(0, 0, W, 108, "F");
  let textX = M;
  if (biz.logo && ds.show_logo !== false) {
    try {
      const p = pdf.getImageProperties(biz.logo);
      const h = 40;
      const w = Math.min(88, (p.width / p.height) * h);
      pdf.addImage(biz.logo, p.fileType, M, 22, w, (w * p.height) / p.width);
      textX = M + w + 12;
    } catch { /* a bad logo does not block the report */ }
  }
  if (ds.show_name !== false) {
    pdf.setFont("helvetica", "bold").setFontSize(16).setTextColor(ink[0], ink[1], ink[2]).text(biz.name || "Report", textX, 42);
  }
  const contact = [ds.show_phone !== false ? biz.phone : "", ds.show_email !== false ? biz.email : ""].filter(Boolean).join("  ·  ");
  if (contact) pdf.setFont("helvetica", "normal").setFontSize(9).setTextColor(ink[0], ink[1], ink[2]).text(contact, textX, 58);
  pdf.setFont("helvetica", "bold").setFontSize(11).text(snap.title, textX, 78, { maxWidth: W - textX - M });

  let y = 132;
  pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(20).text(input.customerName || "Customer", M, y);
  pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(80);
  const when = new Date(snap.scored_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const sub = [input.address, when].filter(Boolean).join("  ·  ");
  pdf.text(sub, M, y + 16);

  const score = snap.score.percent;
  pdf.setFont("helvetica", "bold").setFontSize(28).setTextColor(accent[0], accent[1], accent[2]);
  pdf.text(score == null ? "—" : `${score}%`, W - M, y + 8, { align: "right" });
  pdf.setFont("helvetica", "normal").setFontSize(9).setTextColor(90).text("Overall score", W - M, y + 24, { align: "right" });
  y += 48;

  pdf.setFont("helvetica", "normal").setFontSize(11).setTextColor(30);
  const summary = pdf.splitTextToSize(snap.summary, W - 2 * M) as string[];
  pdf.text(summary, M, y);
  y += summary.length * 14 + 8;
  if (snap.prior) {
    const prior = snap.prior.score_percent == null ? "not scored" : `${snap.prior.score_percent}%`;
    const line = `Last year this visit scored ${prior}.`;
    pdf.setFont("helvetica", "bold").setTextColor(accent[0], accent[1], accent[2]).text(line, M, y);
    y += 22;
  }

  if (snap.next_steps.length) {
    y = ensure(pdf, y, 36);
    pdf.setFont("helvetica", "bold").setFontSize(13).setTextColor(20).text("Recommended next steps", M, y);
    y += 18;
    pdf.setFont("helvetica", "normal").setFontSize(11);
    for (const step of snap.next_steps) {
      const lines = pdf.splitTextToSize(`• ${step.label}${step.note ? ` — ${step.note}` : ""}`, W - 2 * M) as string[];
      y = ensure(pdf, y, lines.length * 14 + 4);
      pdf.setTextColor(180, 83, 9).text(lines, M, y);
      y += lines.length * 14 + 4;
    }
    y += 8;
  }

  let section = "";
  for (const item of snap.items) {
    if (item.section && item.section !== section) {
      section = item.section;
      y = ensure(pdf, y, 28);
      pdf.setFont("helvetica", "bold").setFontSize(9).setTextColor(120).text(section.toUpperCase(), M, y);
      y += 16;
    }
    y = ensure(pdf, y, 36);
    pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(20).text(item.label, M, y);
    const result = item.result || "Not checked";
    const color = RESULT_COLOR[result] ?? [90, 90, 90];
    pdf.setFont("helvetica", "bold").setFontSize(10).setTextColor(color[0], color[1], color[2]).text(result, W - M, y, { align: "right" });
    y += 16;
    pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(50);
    const bits = [
      item.kind === "number" && item.number_value != null ? `${item.number_value}${item.unit ? ` ${item.unit}` : ""}` : "",
      item.note.trim(),
      item.changed ? `Changed from last year: ${item.prior_result}` : item.prior_result ? `Last year: ${item.prior_result}` : "",
    ].filter(Boolean);
    for (const bit of bits) {
      const lines = pdf.splitTextToSize(bit, W - 2 * M) as string[];
      y = ensure(pdf, y, lines.length * 13);
      if (bit.startsWith("Changed")) pdf.setTextColor(180, 83, 9);
      else pdf.setTextColor(50);
      pdf.text(lines, M, y);
      y += lines.length * 13 + 2;
    }
    const thumbs = item.photo_paths.map((path) => photos[path]).filter(Boolean).slice(0, 3);
    if (thumbs.length) {
      y = ensure(pdf, y, 78);
      let x = M;
      for (const src of thumbs) {
        try {
          pdf.addImage(src, "JPEG", x, y, 72, 54);
          x += 80;
        } catch { /* skip a photo that will not embed */ }
      }
      y += 64;
    }
    y += 8;
  }

  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i);
    pdf.setFont("helvetica", "normal").setFontSize(8).setTextColor(140);
    const foot = ds.footer || `${biz.name}  ·  ${snap.title}`;
    pdf.text(foot, M, 770);
    pdf.text(`${i} of ${pages}`, W - M, 770, { align: "right" });
  }
  return pdf;
}

function ensure(pdf: jsPDF, y: number, need: number): number {
  if (y + need < 750) return y;
  pdf.addPage();
  return 56;
}
