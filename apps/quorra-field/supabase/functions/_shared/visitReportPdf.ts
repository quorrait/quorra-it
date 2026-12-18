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
  /** Last year's result. Red when it changed. */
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
const SECTION: Rgb = [100 / 255, 116 / 255, 139 / 255];
const GOOD: Rgb = [19 / 255, 122 / 255, 60 / 255];
const GOOD_BG: Rgb = [227 / 255, 246 / 255, 234 / 255];
const ATTENTION: Rgb = [180 / 255, 35 / 255, 24 / 255];
const ATTENTION_BG: Rgb = [253 / 255, 232 / 255, 230 / 255];
const NEUTRAL: Rgb = [90 / 255, 90 / 255, 90 / 255];
const NEUTRAL_BG: Rgb = [241 / 255, 245 / 255, 249 / 255];
const ZEBRA: Rgb = [248 / 255, 250 / 255, 252 / 255];
const LINE: Rgb = [230 / 255, 234 / 255, 240 / 255];
const CONTENT_RIGHT = PAGE_W - MARGIN;
const CONTENT_W = PAGE_W - 2 * MARGIN;
const PILL_W = 176;
const PILL_H = 20;
const COL_GAP = 16;
const LEFT_W = CONTENT_W - PILL_W - COL_GAP;
const BOTTOM = 72;

/** Status text color. Good is green, needs attention is red, anything else is gray. */
export function statusColor(result: string): Rgb {
  if (result === "Checked - Good" || result === "Checked - Good (with note)") return GOOD;
  if (result === "Checked - Needs attention") return ATTENTION;
  return NEUTRAL;
}

function statusFill(result: string): Rgb {
  if (result === "Checked - Good" || result === "Checked - Good (with note)") return GOOD_BG;
  if (result === "Checked - Needs attention") return ATTENTION_BG;
  return NEUTRAL_BG;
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
  if (c.y - height >= BOTTOM) return;
  continuation(c);
}

function roundedFill(x: number, y: number, w: number, h: number, r: number, fill: Rgb): string[] {
  const radius = Math.min(r, w / 2, h / 2);
  const k = 0.5522847498;
  const n = (v: number) => v.toFixed(2);
  const kr = radius * k;
  return [
    colorOp(fill),
    `${n(x + radius)} ${n(y)} m`,
    `${n(x + w - radius)} ${n(y)} l`,
    `${n(x + w - radius + kr)} ${n(y)} ${n(x + w)} ${n(y + radius - kr)} ${n(x + w)} ${n(y + radius)} c`,
    `${n(x + w)} ${n(y + h - radius)} l`,
    `${n(x + w)} ${n(y + h - radius + kr)} ${n(x + w - radius + kr)} ${n(y + h)} ${n(x + w - radius)} ${n(y + h)} c`,
    `${n(x + radius)} ${n(y + h)} l`,
    `${n(x + radius - kr)} ${n(y + h)} ${n(x)} ${n(y + h - radius + kr)} ${n(x)} ${n(y + h - radius)} c`,
    `${n(x)} ${n(y + radius)} l`,
    `${n(x)} ${n(y + radius - kr)} ${n(x + radius - kr)} ${n(y)} ${n(x + radius)} ${n(y)} c`,
    "f",
  ];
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
  const x = PAGE_W - MARGIN - mark.length * 4.2;
  return [
    ...roundedFill(MARGIN, 44, CONTENT_W, 0.6, 0, LINE),
    colorOp(MUTED),
    "BT",
    "/F1 8 Tf",
    `1 0 0 1 ${MARGIN} 28 Tm`,
    `(${pdfEscape(label)}) Tj`,
    "ET",
    "BT",
    "/F1 8 Tf",
    `1 0 0 1 ${x.toFixed(1)} 28 Tm`,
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
  const titleLines = wrap(model.title || "Report Card", 12, CONTENT_W, true).slice(0, 2);
  const bandH = 128;
  const bandBottom = PAGE_H - bandH;
  c.ops.push(colorOp(accent));
  c.ops.push(`0 ${bandBottom} ${PAGE_W} ${bandH} re`);
  c.ops.push("f");
  c.y = PAGE_H - 42;
  paint(c, (model.businessName || "Report Card").slice(0, 48), 16, "F2", onAccent, MARGIN);
  if (model.contact) {
    c.y = PAGE_H - 62;
    paint(c, model.contact.slice(0, 90), 9, "F1", onAccent, MARGIN);
  }
  c.y = PAGE_H - 88;
  for (const line of titleLines) {
    paint(c, line, 12, "F2", onAccent, MARGIN);
    c.y -= 16;
  }
  c.y = bandBottom - 36;
}

function drawIdentity(c: Cursor, model: VisitPdfModel, accent: Rgb) {
  const score = scoreMark(model.score);
  const cardW = 124;
  const cardH = 84;
  const cardTop = c.y;
  const cardBottom = cardTop - cardH;
  const cardX = CONTENT_RIGHT - cardW;
  c.ops.push(...roundedFill(cardX, cardBottom, cardW, cardH, 12, accent));
  const scoreW = textWidth(score, 26, true);
  const caption = "Overall score";
  const captionW = textWidth(caption, 8, false);
  c.y = cardTop - 38;
  paint(c, score, 26, "F2", [1, 1, 1], cardX + (cardW - scoreW) / 2);
  c.y = cardTop - 60;
  paint(c, caption, 8, "F1", [1, 1, 1], cardX + (cardW - captionW) / 2);
  const nameWidth = cardX - MARGIN - 20;
  c.y = cardTop - 28;
  const name = wrap(model.customerName || "Customer", 14, Math.max(140, nameWidth), true)[0] || "Customer";
  paint(c, name, 14, "F2", INK, MARGIN);
  c.y -= 18;
  const when = model.when.replace(/^Done /, "");
  const sub = [model.address, when].filter(Boolean).join("  ·  ");
  if (sub) paint(c, wrap(sub, 10, nameWidth, false)[0] || sub, 10, "F1", MUTED, MARGIN);
  c.y = cardBottom - 22;
}

interface RowBits {
  labels: string[];
  details: string[];
  priors: string[];
  height: number;
}

function measureRow(item: VisitPdfItem): RowBits {
  const labels = wrap(item.label || "Item", 12, LEFT_W, true);
  const details = item.detail ? wrap(item.detail, 10, LEFT_W, false).filter(Boolean) : [];
  const priors = item.prior ? wrap(item.prior, 10, LEFT_W, false).filter(Boolean) : [];
  const textH = labels.length * 15 + details.length * 13 + priors.length * 13;
  return { labels, details, priors, height: Math.max(PILL_H + 20, textH + 20) };
}

function drawPill(c: Cursor, result: string, rowTop: number, rowH: number) {
  const pillX = CONTENT_RIGHT - PILL_W;
  const pillBottom = rowTop - rowH + (rowH - PILL_H) / 2;
  c.ops.push(...roundedFill(pillX, pillBottom, PILL_W, PILL_H, PILL_H / 2, statusFill(result)));
  const size = 8;
  const width = textWidth(result, size, true);
  c.y = pillBottom + 6.5;
  paint(c, result, size, "F2", statusColor(result), pillX + (PILL_W - width) / 2);
}

function drawRow(c: Cursor, item: VisitPdfItem, bits: RowBits, zebra: boolean) {
  const top = c.y;
  const bottom = top - bits.height;
  if (zebra) {
    c.ops.push(colorOp(ZEBRA));
    c.ops.push(`${MARGIN} ${bottom.toFixed(2)} ${CONTENT_W} ${bits.height.toFixed(2)} re`);
    c.ops.push("f");
  }
  drawPill(c, item.result || "Not checked", top, bits.height);
  c.y = top - 16;
  for (const line of bits.labels) {
    paint(c, line, 12, "F2", INK, MARGIN);
    c.y -= 15;
  }
  for (const line of bits.details) {
    paint(c, line, 10, "F1", DETAIL, MARGIN);
    c.y -= 13;
  }
  for (const line of bits.priors) {
    paint(c, line, 10, "F1", item.priorAttention ? ATTENTION : DETAIL, MARGIN);
    c.y -= 13;
  }
  c.ops.push(colorOp(LINE));
  c.ops.push(`${MARGIN} ${bottom.toFixed(2)} ${CONTENT_W} 0.6 re`);
  c.ops.push("f");
  c.y = bottom;
}

function drawSteps(c: Cursor, steps: string[]) {
  const innerW = CONTENT_W - 28;
  const lines = steps.flatMap((step) => wrap(step, 11, innerW, false));
  const boxH = 18 + 16 + lines.length * 15 + 12;
  room(c, boxH + 8);
  const top = c.y;
  const bottom = top - boxH;
  c.ops.push(...roundedFill(MARGIN, bottom, CONTENT_W, boxH, 10, ATTENTION_BG));
  c.y = top - 20;
  paint(c, "Recommended next steps", 12, "F2", ATTENTION, MARGIN + 14);
  c.y -= 18;
  for (const line of lines) {
    paint(c, line, 11, "F1", ATTENTION, MARGIN + 14);
    c.y -= 15;
  }
  c.y = bottom - 18;
}

/** Build a Report Card the customer can open. The stored file is preferred when portal-report has one. */
export function buildVisitReportPdf(model: VisitPdfModel): Uint8Array {
  const accent = rgbOf(model.accent);
  const onAccent = inkOn(accent);
  const c: Cursor = { pages: [], ops: [], y: PAGE_H - 96, title: model.title || "Report Card" };
  drawBand(c, model, accent, onAccent);
  drawIdentity(c, model, accent);
  if (model.summary) {
    block(c, model.summary, 11, "F1", BODY, 4, CONTENT_W);
    c.y -= 6;
  }
  if (model.prior) {
    block(c, model.prior, 11, "F2", accent, 3, CONTENT_W);
    c.y -= 8;
  }
  if (model.steps.length) drawSteps(c, model.steps);
  let section = "";
  let rowIndex = 0;
  for (const item of model.items) {
    const bits = measureRow(item);
    const newSection = Boolean(item.section) && item.section !== section;
    room(c, bits.height + (newSection ? 26 : 0));
    if (newSection) {
      c.y -= 14;
      paint(c, item.section.toUpperCase(), 9, "F2", SECTION, MARGIN);
      c.y -= 12;
      section = item.section;
    }
    drawRow(c, item, bits, rowIndex % 2 === 1);
    rowIndex += 1;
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
