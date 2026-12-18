import { jsPDF } from "jspdf";
import type { Business } from "./types";
import { docSettings, hexToRgb, readableOn } from "./docSettings";
import type { ReportSnapshot } from "./healthReport";

const GOOD: [number, number, number] = [19, 122, 60];
const GOOD_BG: [number, number, number] = [227, 246, 234];
const BAD: [number, number, number] = [180, 35, 24];
const BAD_BG: [number, number, number] = [253, 232, 230];
const NEUTRAL: [number, number, number] = [90, 90, 90];
const NEUTRAL_BG: [number, number, number] = [241, 245, 249];
const ZEBRA: [number, number, number] = [248, 250, 252];
const LINE: [number, number, number] = [230, 234, 240];

const W = 612;
const M = 48;
const RIGHT = W - M;
const CONTENT_W = W - 2 * M;
const PILL_W = 176;
const PILL_H = 20;
const COL_GAP = 16;
const LEFT_W = CONTENT_W - PILL_W - COL_GAP;
const PAGE_BOTTOM = 64;

function statusInk(result: string): [number, number, number] {
  if (result === "Checked - Good" || result === "Checked - Good (with note)") return GOOD;
  if (result === "Checked - Needs attention") return BAD;
  return NEUTRAL;
}

function statusBg(result: string): [number, number, number] {
  if (result === "Checked - Good" || result === "Checked - Good (with note)") return GOOD_BG;
  if (result === "Checked - Needs attention") return BAD_BG;
  return NEUTRAL_BG;
}

/** Branded visit report. The customer portal PDF uses the same columns, pills, and spacing. */
export function buildHealthReportPdf(input: {
  business: Business;
  customerName: string;
  address?: string;
  snapshot: ReportSnapshot;
  /** storage path or data URL from the snapshot, mapped to a JPEG/PNG data URL. */
  photos?: Record<string, string>;
}): jsPDF {
  const pdf = new jsPDF({ unit: "pt", format: "letter" });
  const biz = input.business;
  const snap = input.snapshot;
  const ds = docSettings(biz.doc_settings);
  const accent = hexToRgb(ds.accent);
  const ink = readableOn(accent);
  const photos = input.photos ?? {};
  const title = snap.title || "Report Card";

  const bandH = 128;
  pdf.setFillColor(accent[0], accent[1], accent[2]).rect(0, 0, W, bandH, "F");
  let textX = M;
  if (biz.logo && ds.show_logo !== false) {
    try {
      const p = pdf.getImageProperties(biz.logo);
      const h = 36;
      const w = Math.min(80, (p.width / p.height) * h);
      pdf.addImage(biz.logo, p.fileType, M, 28, w, (w * p.height) / p.width);
      textX = M + w + 12;
    } catch { /* a bad logo does not block the report */ }
  }
  const headerW = RIGHT - textX;
  if (ds.show_name !== false) {
    pdf.setFont("helvetica", "bold").setFontSize(16).setTextColor(ink[0], ink[1], ink[2]).text(biz.name || "Report", textX, 48);
  }
  const contact = [ds.show_phone !== false ? biz.phone : "", ds.show_email !== false ? biz.email : ""].filter(Boolean).join("  ·  ");
  if (contact) pdf.setFont("helvetica", "normal").setFontSize(9).setTextColor(ink[0], ink[1], ink[2]).text(contact, textX, 66, { maxWidth: headerW });
  pdf.setFont("helvetica", "bold").setFontSize(12).text(title, textX, 92, { maxWidth: headerW });

  let y = bandH + 36;
  const cardW = 124;
  const cardH = 84;
  const cardX = RIGHT - cardW;
  pdf.setFillColor(accent[0], accent[1], accent[2]);
  pdf.roundedRect(cardX, y, cardW, cardH, 12, 12, "F");
  const score = snap.score.percent == null ? "-" : `${snap.score.percent}%`;
  pdf.setFont("helvetica", "bold").setFontSize(26).setTextColor(255, 255, 255);
  pdf.text(score, cardX + cardW / 2, y + 40, { align: "center" });
  pdf.setFont("helvetica", "normal").setFontSize(8).text("Overall score", cardX + cardW / 2, y + 58, { align: "center" });

  const nameW = cardX - M - 20;
  pdf.setFont("helvetica", "bold").setFontSize(14).setTextColor(20);
  pdf.text(input.customerName || "Customer", M, y + 30, { maxWidth: nameW });
  pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(90);
  const when = new Date(snap.scored_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const sub = [input.address, when].filter(Boolean).join("  ·  ");
  if (sub) pdf.text(sub, M, y + 48, { maxWidth: nameW });
  y += cardH + 22;

  if (snap.summary) {
    pdf.setFont("helvetica", "normal").setFontSize(11).setTextColor(30);
    const summary = pdf.splitTextToSize(snap.summary, CONTENT_W) as string[];
    pdf.text(summary, M, y);
    y += summary.length * 15 + 8;
  }
  if (snap.prior) {
    const prior = snap.prior.score_percent == null ? "not scored" : `${snap.prior.score_percent}%`;
    pdf.setFont("helvetica", "bold").setFontSize(11).setTextColor(accent[0], accent[1], accent[2]);
    pdf.text(`Last year this visit scored ${prior}.`, M, y);
    y += 22;
  }
  if (snap.next_steps.length) y = drawSteps(pdf, y, snap.next_steps);

  let section = "";
  let rowIndex = 0;
  for (const item of snap.items) {
    const result = item.result || "Not checked";
    const bits = [
      item.kind === "number" && item.number_value != null ? `${item.number_value}${item.unit ? ` ${item.unit}` : ""}` : "",
      item.note.trim(),
    ].filter(Boolean);
    const priorLine = item.changed && item.prior_result
      ? `Changed from last year: ${item.prior_result}`
      : item.prior_result ? `Last year: ${item.prior_result}` : "";
    const labels = pdf.splitTextToSize(item.label, LEFT_W) as string[];
    const details = bits.flatMap((bit) => pdf.splitTextToSize(bit, LEFT_W) as string[]);
    const priors = priorLine ? pdf.splitTextToSize(priorLine, LEFT_W) as string[] : [];
    const thumbs = item.photo_paths.map((path) => photos[path]).filter(Boolean).slice(0, 3);
    const textH = labels.length * 15 + details.length * 13 + priors.length * 13;
    const photoH = thumbs.length ? 64 : 0;
    const rowH = Math.max(PILL_H + 20, textH + 20 + photoH);
    const newSection = Boolean(item.section) && item.section !== section;
    y = ensure(pdf, y, rowH + (newSection ? 26 : 0));
    if (newSection) {
      y += 14;
      pdf.setFont("helvetica", "bold").setFontSize(9).setTextColor(100, 116, 139).text(item.section.toUpperCase(), M, y);
      y += 12;
      section = item.section;
    }
    if (rowIndex % 2 === 1) {
      pdf.setFillColor(ZEBRA[0], ZEBRA[1], ZEBRA[2]).rect(M, y, CONTENT_W, rowH, "F");
    }
    const pillY = y + (rowH - PILL_H) / 2;
    const bg = statusBg(result);
    pdf.setFillColor(bg[0], bg[1], bg[2]).roundedRect(RIGHT - PILL_W, pillY, PILL_W, PILL_H, PILL_H / 2, PILL_H / 2, "F");
    const tone = statusInk(result);
    pdf.setFont("helvetica", "bold").setFontSize(8).setTextColor(tone[0], tone[1], tone[2]);
    pdf.text(result, RIGHT - PILL_W / 2, pillY + 13, { align: "center" });

    let textY = y + 16;
    pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(20);
    for (const line of labels) {
      pdf.text(line, M, textY);
      textY += 15;
    }
    pdf.setFont("helvetica", "normal").setFontSize(10).setTextColor(50);
    for (const line of details) {
      pdf.text(line, M, textY);
      textY += 13;
    }
    if (priors.length) {
      if (item.changed) pdf.setTextColor(BAD[0], BAD[1], BAD[2]);
      for (const line of priors) {
        pdf.text(line, M, textY);
        textY += 13;
      }
    }
    if (thumbs.length) {
      let x = M;
      for (const src of thumbs) {
        try {
          pdf.addImage(src, "JPEG", x, textY, 72, 54);
          x += 80;
        } catch { /* skip a photo that will not embed */ }
      }
    }
    pdf.setDrawColor(LINE[0], LINE[1], LINE[2]).setLineWidth(0.6).line(M, y + rowH, RIGHT, y + rowH);
    y += rowH;
    rowIndex += 1;
  }
  if (!snap.items.length && !snap.summary) {
    pdf.setFont("helvetica", "normal").setFontSize(11).setTextColor(90).text("This Report Card has no saved details.", M, y);
  }

  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    pdf.setPage(i);
    pdf.setDrawColor(LINE[0], LINE[1], LINE[2]).setLineWidth(0.6).line(M, 748, RIGHT, 748);
    pdf.setFont("helvetica", "normal").setFontSize(8).setTextColor(120);
    const foot = ds.footer || `${biz.name}  ·  ${title}`;
    pdf.text(foot, M, 764);
    pdf.text(`${i} of ${pages}`, RIGHT, 764, { align: "right" });
  }
  return pdf;
}

function drawSteps(pdf: jsPDF, y: number, steps: ReportSnapshot["next_steps"]): number {
  const lines = steps.flatMap((step) => pdf.splitTextToSize(`- ${step.label}${step.note ? ` - ${step.note}` : ""}`, CONTENT_W - 28) as string[]);
  const boxH = 18 + 16 + lines.length * 15 + 12;
  y = ensure(pdf, y, boxH + 8);
  pdf.setFillColor(BAD_BG[0], BAD_BG[1], BAD_BG[2]).roundedRect(M, y, CONTENT_W, boxH, 10, 10, "F");
  pdf.setFont("helvetica", "bold").setFontSize(12).setTextColor(BAD[0], BAD[1], BAD[2]).text("Recommended next steps", M + 14, y + 20);
  pdf.setFont("helvetica", "normal").setFontSize(11);
  let lineY = y + 38;
  for (const line of lines) {
    pdf.text(line, M + 14, lineY);
    lineY += 15;
  }
  return y + boxH + 18;
}

function ensure(pdf: jsPDF, y: number, need: number): number {
  if (y + need < 792 - PAGE_BOTTOM) return y;
  pdf.addPage();
  return 56;
}
