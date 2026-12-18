/** Letter-size Report Card PDF. Helvetica only, so it builds in the edge function without a PDF library. */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 48;
const encoder = new TextEncoder();

export interface VisitPdfItem {
  section: string;
  label: string;
  result: string;
  /** Number and note, under the item name. */
  detail: string;
  /** Last year's result. Amber when it changed. */
  prior?: string;
  priorAttention?: boolean;
}

export interface VisitPdfModel {
  businessName: string;
  contact: string;
  customerName: string;
  address: string;
  title: string;
  when: string;
  score: string;
  summary: string;
  prior: string;
  steps: string[];
  items: VisitPdfItem[];
  accent: string;
}

type Rgb = [number, number, number];

const NAVY: Rgb = [15 / 255, 39 / 255, 66 / 255];
const INK: Rgb = [20 / 255, 20 / 255, 20 / 255];
const BODY: Rgb = [30 / 255, 30 / 255, 30 / 255];
const DETAIL: Rgb = [50 / 255, 50 / 255, 50 / 255];
const MUTED: Rgb = [90 / 255, 90 / 255, 90 / 255];
const SECTION: Rgb = [120 / 255, 120 / 255, 120 / 255];
/** Same greens and ambers as the office Report Card in src/lib/healthReportPdf.ts. */
const GOOD: Rgb = [19 / 255, 122 / 255, 60 / 255];
const ATTENTION: Rgb = [180 / 255, 83 / 255, 9 / 255];
const NEUTRAL: Rgb = [90 / 255, 90 / 255, 90 / 255];

/** Status color for one checklist line. Good is green, needs attention is amber, anything else is gray. */
export function statusColor(result: string): Rgb {
  if (result === "Checked - Good" || result === "Checked - Good (with note)") return GOOD;
  if (result === "Checked - Needs attention") return ATTENTION;
  return NEUTRAL;
}

function sanitize(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/[^\x09\x0A\x20-\x7E\u00B7\u2022\u2013\u2014]/g, "?");
}

const WINANSI: Record<string, string> = {
  "\u00B7": "\\267", // middle dot, used between the phone, the date, and the footer
  "\u2022": "\\225",
  "\u2013": "\\226",
  "\u2014": "\\227",
};

function pdfEscape(text: string): string {
  let out = "";
  for (const ch of text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")) {
    if (ch === "\\") out += "\\\\";
    else if (ch === "(") out += "\\(";
    else if (ch === ")") out += "\\)";
    else if (ch === "\n" || (ch >= " " && ch <= "~")) out += ch;
    else out += WINANSI[ch] ?? "?";
  }
  return out;
}

function rgbOf(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return NAVY;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function inkOn(color: [number, number, number]): [number, number, number] {
  const y = (color[0] * 255 * 299 + color[1] * 255 * 587 + color[2] * 255 * 114) / 1000;
  return y > 150 ? INK : [1, 1, 1];
}

function colorOp(color: Rgb): string {
  return `${color[0].toFixed(3)} ${color[1].toFixed(3)} ${color[2].toFixed(3)} rg`;
}

function textWidth(text: string, size: number, bold: boolean): number {
  return sanitize(text).replace(/\n/g, "").length * size * (bold ? 0.56 : 0.5);
}

function wrap(text: string, size: number, maxWidth: number, bold: boolean): string[] {
  const unit = size * (bold ? 0.56 : 0.5);
  const width = (s: string) => s.length * unit;
  const lines: string[] = [];
  const paras = sanitize(text).split("\n");
  for (const para of paras) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (width(next) <= maxWidth) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      if (width(word) <= maxWidth) {
        line = word;
        continue;
      }
      let rest = word;
      const take = Math.max(1, Math.floor(maxWidth / unit));
      while (width(rest) > maxWidth) {
        lines.push(rest.slice(0, take));
        rest = rest.slice(take);
      }
      line = rest;
    }
    if (line) lines.push(line);
  }
  return lines.length ? lines : [""];
}

interface Cursor {
  pages: string[][];
  ops: string[];
  y: number;
  title: string;
}

function paint(c: Cursor, text: string, size: number, font: "F1" | "F2", color: Rgb, x: number) {
  c.ops.push(colorOp(color));
  c.ops.push("BT");
  c.ops.push(`/${font} ${size} Tf`);
  c.ops.push(`1 0 0 1 ${x.toFixed(1)} ${c.y.toFixed(1)} Tm`);
  c.ops.push(`(${pdfEscape(text)}) Tj`);
  c.ops.push("ET");
}

function continuation(c: Cursor) {
  c.pages.push(c.ops);
  c.ops = [];
  c.y = PAGE_H - MARGIN;
  const lines = wrap(c.title, 10, PAGE_W - 2 * MARGIN, true);
  for (const line of lines.slice(0, 2)) {
    paint(c, line, 10, "F2", MUTED, MARGIN);
    c.y -= 14;
  }
  c.y -= 8;
}

function room(c: Cursor, height: number) {
  if (c.pages.length === 0 && c.ops.length === 0) return;
  if (c.y - height >= MARGIN) return;
  continuation(c);
}

function paintRight(c: Cursor, text: string, size: number, font: "F1" | "F2", color: Rgb) {
  const x = PAGE_W - MARGIN - textWidth(text, size, font === "F2");
  paint(c, text, size, font, color, Math.max(MARGIN, x));
}

function block(c: Cursor, text: string, size: number, font: "F1" | "F2", color: Rgb, gap = 4, maxWidth = PAGE_W - 2 * MARGIN) {
  const bold = font === "F2";
  const lines = wrap(text, size, maxWidth, bold);
  const lineH = size + gap;
  for (const line of lines) {
    room(c, lineH);
    if (line) paint(c, line, size, font, color, MARGIN);
    c.y -= lineH;
  }
}

function footer(label: string, page: number, total: number): string[] {
  const mark = `${page} of ${total}`;
  const x = PAGE_W - MARGIN - mark.length * 4;
  return [
    colorOp(MUTED),
    "BT",
    "/F1 8 Tf",
    `1 0 0 1 ${MARGIN} 32 Tm`,
    `(${pdfEscape(label)}) Tj`,
    "ET",
    "BT",
    "/F1 8 Tf",
    `1 0 0 1 ${x.toFixed(1)} 32 Tm`,
    `(${pdfEscape(mark)}) Tj`,
    "ET",
  ];
}

function serialize(objects: string[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  const push = (text: string) => {
    chunks.push(encoder.encode(text));
  };
  const length = () => chunks.reduce((n, chunk) => n + chunk.length, 0);
  push("%PDF-1.4\n");
  objects.forEach((body, index) => {
    offsets.push(length());
    push(`${index + 1} 0 obj\n${body}\nendobj\n`);
  });
  const startxref = length();
  const size = objects.length + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) xref += `${String(offset).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  push(xref);
  const out = new Uint8Array(length());
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

function scoreMark(score: string): string {
  const match = /^Score (\d{1,3})%$/.exec(score);
  if (match) return `${match[1]}%`;
  if (score === "Score not recorded") return "-";
  return score || "-";
}

function drawBand(c: Cursor, model: VisitPdfModel, accent: Rgb, onAccent: Rgb) {
  const titleLines = wrap(model.title || "Report Card", 11, PAGE_W - 2 * MARGIN, true).slice(0, 2);
  const bandH = titleLines.length > 1 ? 108 : 96;
  const bandBottom = PAGE_H - bandH;
  c.ops.push(colorOp(accent));
  c.ops.push(`0 ${bandBottom} ${PAGE_W} ${bandH} re`);
  c.ops.push("f");
  c.y = PAGE_H - 34;
  paint(c, (model.businessName || "Report Card").slice(0, 48), 16, "F2", onAccent, MARGIN);
  if (model.contact) {
    c.y = PAGE_H - 52;
    paint(c, model.contact.slice(0, 90), 9, "F1", onAccent, MARGIN);
  }
  c.y = PAGE_H - 74;
  for (const line of titleLines) {
    paint(c, line, 11, "F2", onAccent, MARGIN);
    c.y -= 14;
  }
  c.y = bandBottom - 24;
}

function drawIdentity(c: Cursor, model: VisitPdfModel, accent: Rgb) {
  const score = scoreMark(model.score);
  const scoreSize = score.length > 4 ? 16 : 28;
  room(c, 36);
  const nameWidth = PAGE_W - 2 * MARGIN - textWidth(score, scoreSize, true) - 16;
  const name = wrap(model.customerName || "Customer", 12, Math.max(160, nameWidth), true)[0] || "Customer";
  paint(c, name, 12, "F2", INK, MARGIN);
  paintRight(c, score, scoreSize, "F2", accent);
  c.y -= 16;
  const when = model.when.replace(/^Done /, "");
  const sub = [model.address, when].filter(Boolean).join("  ·  ");
  if (sub) paint(c, wrap(sub, 10, PAGE_W - 2 * MARGIN - 90, false)[0] || sub, 10, "F1", MUTED, MARGIN);
  paintRight(c, "Overall score", 9, "F1", MUTED);
  c.y -= 20;
}

function drawItem(c: Cursor, item: VisitPdfItem) {
  const result = item.result || "Not checked";
  const color = statusColor(result);
  const resultWidth = textWidth(result, 10, true);
  const labelWidth = Math.max(160, PAGE_W - 2 * MARGIN - resultWidth - 16);
  const labels = wrap(item.label || "Item", 12, labelWidth, true);
  room(c, 18);
  paint(c, labels[0] || "Item", 12, "F2", INK, MARGIN);
  paintRight(c, result, 10, "F2", color);
  c.y -= 16;
  for (const extra of labels.slice(1)) {
    room(c, 16);
    paint(c, extra, 12, "F2", INK, MARGIN);
    c.y -= 16;
  }
  if (item.detail) block(c, item.detail, 10, "F1", DETAIL, 3);
  if (item.prior) block(c, item.prior, 10, "F1", item.priorAttention ? ATTENTION : DETAIL, 3);
  c.y -= 6;
}

/** Build a Report Card the customer can open. The stored file is preferred when portal-report has one. */
export function buildVisitReportPdf(model: VisitPdfModel): Uint8Array {
  const accent = rgbOf(model.accent);
  const onAccent = inkOn(accent);
  const c: Cursor = { pages: [], ops: [], y: PAGE_H - 96, title: model.title || "Report Card" };
  drawBand(c, model, accent, onAccent);
  drawIdentity(c, model, accent);
  if (model.summary) block(c, model.summary, 11, "F1", BODY, 3);
  if (model.prior) {
    c.y -= 4;
    block(c, model.prior, 11, "F2", accent, 3);
  }
  if (model.steps.length) {
    c.y -= 8;
    block(c, "Recommended next steps", 13, "F2", INK);
    for (const step of model.steps) block(c, step, 11, "F1", ATTENTION, 3);
  }
  let section = "";
  for (const item of model.items) {
    if (item.section && item.section !== section) {
      section = item.section;
      c.y -= 8;
      block(c, section.toUpperCase(), 9, "F2", SECTION);
    }
    drawItem(c, item);
  }
  if (!model.items.length && !model.summary) {
    c.y -= 6;
    block(c, "This Report Card has no saved details.", 11, "F1", MUTED);
  }
  c.pages.push(c.ops);
  const label = [model.businessName, model.title].filter(Boolean).join("  ·  ").slice(0, 90);
  const streams = c.pages.map((ops, index) => {
    const stream = [...ops, ...footer(label, index + 1, c.pages.length)].join("\n");
    const length = encoder.encode(stream).length;
    return `<< /Length ${length} >>\nstream\n${stream}\nendstream`;
  });
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] /Count ${streams.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
  ];
  streams.forEach((stream, index) => {
    const pageObj = 5 + index * 2;
    const contentObj = pageObj + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Contents ${contentObj} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`);
    objects.push(stream);
  });
  return serialize(objects);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** America/Los_Angeles matches the membership dates on the portal. */
export function formatReportDate(iso: string | null): string {
  if (!iso) return "";
  const raw = iso.trim();
  const d = new Date(raw.length === 10 ? `${raw}T12:00:00Z` : raw);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "America/Los_Angeles",
  }).format(d);
}

export function pdfDownloadName(title: string): string {
  const clean = title.replace(/[^A-Za-z0-9]+/g, " ").trim().replace(/\s+/g, "-").slice(0, 60);
  return `${clean || "Report-Card"}.pdf`;
}

/** Turn a job_reports.snapshot into the PDF model. Missing fields stay blank instead of throwing. */
export function visitPdfModel(input: {
  businessName: string;
  phone: string;
  email: string;
  customerName: string;
  address: string;
  fallbackTitle: string;
  doneAt: string | null;
  snapshot: unknown;
  accent: string | null;
}): VisitPdfModel {
  const snap = record(input.snapshot);
  const score = record(snap?.score);
  const percent = typeof score?.percent === "number" ? score.percent : null;
  const prior = record(snap?.prior);
  const priorPercent = typeof prior?.score_percent === "number" ? prior.score_percent : null;
  const items: VisitPdfItem[] = [];
  if (Array.isArray(snap?.items)) {
    for (const raw of snap.items) {
      const item = record(raw);
      if (!item) continue;
      const bits = [textOf(item.note)].filter(Boolean);
      const rawNumber = item.number_value;
      const number = typeof rawNumber === "number" ? String(rawNumber) : typeof rawNumber === "string" ? rawNumber.trim() : "";
      const unit = textOf(item.unit);
      if (number) bits.unshift(unit ? `${number} ${unit}` : number);
      const priorResult = textOf(item.prior_result);
      const changed = item.changed === true && priorResult.length > 0;
      items.push({
        section: textOf(item.section),
        label: textOf(item.label) || "Item",
        result: textOf(item.result) || "Not checked",
        detail: bits.join(" - ").slice(0, 500),
        prior: changed ? `Changed from last year: ${priorResult}` : priorResult ? `Last year: ${priorResult}` : "",
        priorAttention: changed,
      });
    }
  }
  const steps: string[] = [];
  if (Array.isArray(snap?.next_steps)) {
    for (const raw of snap.next_steps) {
      const step = record(raw);
      if (!step) continue;
      const label = textOf(step.label);
      if (!label) continue;
      const note = textOf(step.note);
      steps.push(note ? `- ${label} - ${note}` : `- ${label}`);
    }
  }
  const contact = [input.phone, input.email].map((part) => part.trim()).filter(Boolean).join("  ·  ");
  const when = formatReportDate(textOf(snap?.scored_at) || input.doneAt);
  return {
    businessName: input.businessName.trim().slice(0, 120) || "Report Card",
    contact: contact.slice(0, 160),
    customerName: input.customerName.trim().slice(0, 120),
    address: input.address.trim().slice(0, 200),
    title: (textOf(snap?.title) || input.fallbackTitle || "Report Card").slice(0, 120),
    when: when ? `Done ${when}` : "",
    score: percent == null ? "Score not recorded" : `Score ${percent}%`,
    summary: textOf(snap?.summary).slice(0, 600),
    prior: prior ? `Last year this visit scored ${priorPercent == null ? "not scored" : `${priorPercent}%`}.` : "",
    steps,
    items,
    accent: input.accent && /^#[0-9A-Fa-f]{6}$/.test(input.accent) ? input.accent : "#0F2742",
  };
}
