/**
 * Import C&C Plumbing Pros from Housecall Pro and the cleaned FieldPulse history.
 *
 * Dry-run is the default. Nothing is written unless you pass --apply.
 *
 * Books of record (original numbers are kept; FieldPulse wins when the same
 * invoice is in both products, for example FieldPulse #1177 and Housecall Pro #3):
 *   hcp-customers.csv, hcp-jobs.csv, hcp-invoices.csv
 *   hcp-pricebook-services.csv, hcp-pricebook-materials.csv
 *   fieldpulse/fp-customers.csv, fp-customers-detailed.csv
 *   fieldpulse/fp-work-orders.csv          (start/end times for history work orders)
 *   fieldpulse/fp-pricebook-services-reconstructed.csv
 *   fieldpulse/fp-history-invoices.csv
 *   fieldpulse/fp-history-estimates.csv
 *   fieldpulse/fp-history-work-orders.csv
 *   fieldpulse/fp-history-payments.csv
 *   fieldpulse/fp-payments-outside-fieldpulse.csv
 *   fieldpulse/fp-invoice-items.csv
 *   fieldpulse/fp-history-excluded-test.csv      (when present)
 *   fieldpulse/fp-history-status-corrections.csv (when present)
 *   fieldpulse/fp-history-outstanding.csv        (when present)
 *
 * fp-invoices*.csv, fp-payments.csv, fp-estimates.csv, and fp-projects.csv are
 * not imported. Globs of those names double-count the cleaned history.
 *
 * Historical invoices are stored with qbo_hash "imported" and no qbo_id.
 * After a successful apply, business.invoice_next (keyed by owner_id) becomes
 * max(invoice number) + 1.
 *
 * Known result on the real C&C export: 116 customers, 194 price book items,
 * 37 jobs, 83 estimates ($134,284.98), 96 invoices ($68,776.06; 93 paid,
 * 2 open, 1 void), 95 payments ($67,094.46).
 *
 * Usage:
 *   node scripts/import-cc-plumbing.mjs --dir /path/to/unzipped
 *   IMPORT_BUSINESS_ID=<owner uuid> SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     node scripts/import-cc-plumbing.mjs --dir /path/to/unzipped --apply
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const EXCL_IDS = new Set(["14384343", "14384389"]);

const ROOT_FILES = [
  "hcp-customers.csv",
  "hcp-jobs.csv",
  "hcp-invoices.csv",
  "hcp-pricebook-services.csv",
  "hcp-pricebook-materials.csv",
];

const FP_FILES = [
  "fp-customers.csv",
  "fp-customers-detailed.csv",
  "fp-work-orders.csv",
  "fp-pricebook-services-reconstructed.csv",
  "fp-invoice-items.csv",
  "fp-history-invoices.csv",
  "fp-history-estimates.csv",
  "fp-history-work-orders.csv",
  "fp-history-payments.csv",
  "fp-payments-outside-fieldpulse.csv",
  "fp-history-excluded-test.csv",
  "fp-history-status-corrections.csv",
  "fp-history-outstanding.csv",
];

const REQUIRED = new Set([
  "hcp-customers.csv",
  "hcp-jobs.csv",
  "hcp-invoices.csv",
  "hcp-pricebook-services.csv",
  "hcp-pricebook-materials.csv",
  "fieldpulse/fp-customers.csv",
  "fieldpulse/fp-customers-detailed.csv",
  "fieldpulse/fp-work-orders.csv",
  "fieldpulse/fp-pricebook-services-reconstructed.csv",
  "fieldpulse/fp-invoice-items.csv",
  "fieldpulse/fp-history-invoices.csv",
  "fieldpulse/fp-history-estimates.csv",
  "fieldpulse/fp-history-work-orders.csv",
  "fieldpulse/fp-history-payments.csv",
  "fieldpulse/fp-payments-outside-fieldpulse.csv",
]);

const IGNORED_NAMES = new Set([
  "fp-invoices.csv",
  "fp-invoices-list.csv",
  "fp-invoice-details.csv",
  "fp-payments.csv",
  "fp-estimates.csv",
  "fp-projects.csv",
]);

export function parseCsv(text) {
  const out = [];
  let row = [];
  let cur = "";
  let q = false;
  const t = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') {
        if (t[i + 1] === '"') { cur += '"'; i++; }
        else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.some((x) => x.trim() !== "")) out.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) out.push(row);
  return out;
}

/** Data rows under the header that contains `key`. A blank or grouped first row is skipped. */
export function table(text, key) {
  const rows = parseCsv(text);
  for (let i = 0; i < rows.length; i++) {
    const header = rows[i].map((c) => c.trim());
    if (!header.includes(key)) continue;
    const out = [];
    for (const cells of rows.slice(i + 1)) {
      if (!cells.some((c) => c.trim())) continue;
      const d = {};
      header.forEach((h, j) => {
        if (h && !(h in d)) d[h] = (cells[j] ?? "").trim();
      });
      out.push(d);
    }
    return out;
  }
  throw new Error(`no header ${key}`);
}

export function clean(v) {
  const s = String(v ?? "").replace(/\u00a0/g, " ").trim();
  return s === "-" || s === "—" ? "" : s;
}

export function phoneKey(s) {
  let d = String(s ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length >= 10 ? d.slice(-10) : "";
}

export function emailKey(s) {
  const e = String(s ?? "").trim().toLowerCase();
  return e.includes("@") ? e : "";
}

export function addrKey(s) {
  let a = String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  a = a.replace(/\b(california|ca)\b.*$/, "").trim();
  a = a.replace(/\broad\b/g, "rd").replace(/\bstreet\b/g, "st").replace(/\blane\b/g, "ln");
  a = a.replace(/\bdrive\b/g, "dr").replace(/\bcourt\b/g, "ct").replace(/\bcircle\b/g, "cir");
  a = a.replace(/\bavenue\b/g, "ave").replace(/\bway\b/g, "way");
  return a.length >= 8 ? a : "";
}

export function fpId(s) {
  return String(s ?? "").replace(/\D/g, "");
}

export function cents(s) {
  const n = parseFloat(String(s ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

function nameKey(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function fmtPhone(p) {
  const k = phoneKey(p);
  return k ? `(${k.slice(0, 3)}) ${k.slice(3, 6)}-${k.slice(6)}` : (p || "");
}

export function isTestName(name, tags = "") {
  const n = String(name ?? "").trim().toLowerCase();
  if (n === "test customer" || n === "test account") return true;
  return String(tags ?? "").toLowerCase().includes("test account");
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function laOffsetMinutes(instant) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = {};
  for (const p of fmt.formatToParts(instant)) parts[p.type] = p.value;
  let hour = +parts.hour;
  let day = +parts.day;
  if (hour === 24) { hour = 0; day += 1; }
  const asIfUtc = Date.UTC(+parts.year, +parts.month - 1, day, hour, +parts.minute, +parts.second);
  return Math.round((asIfUtc - instant.getTime()) / 60000);
}

/** Wall-clock America/Los_Angeles time as an ISO string with the Pacific offset. */
export function zonedIso(y, m, d, hh, mm, ss = 0) {
  let offset = laOffsetMinutes(new Date(Date.UTC(y, m - 1, d, hh, mm, ss)));
  let utc = Date.UTC(y, m - 1, d, hh, mm, ss) - offset * 60000;
  const offset2 = laOffsetMinutes(new Date(utc));
  if (offset2 !== offset) {
    offset = offset2;
    utc = Date.UTC(y, m - 1, d, hh, mm, ss) - offset * 60000;
  }
  const sign = offset <= 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${y}-${pad(m)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function ymd(s) {
  const t = clean(s);
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return [+m[1], +m[2], +m[3]];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(t);
  if (m) {
    const year = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    return [year, +m[1], +m[2]];
  }
  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  m = /^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(t);
  const mon = m && months[m[1].slice(0, 3).toLowerCase()];
  if (m && mon) return [+m[3], mon, +m[2]];
  return null;
}

function parseTime(s) {
  const t = clean(s);
  const ampm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)$/i.exec(t);
  if (ampm) {
    let h = +ampm[1] % 12;
    if (ampm[4].toLowerCase() === "pm") h += 12;
    return [h, +ampm[2], +(ampm[3] || 0)];
  }
  const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(t);
  if (hm) return [+hm[1], +hm[2], +(hm[3] || 0)];
  return [12, 0, 0];
}

/** Noon Pacific on a calendar date, matching the history import. */
export function noonPt(s) {
  const y = ymd(s);
  if (!y) return null;
  return zonedIso(y[0], y[1], y[2], 12, 0, 0);
}

function dateOnly(s) {
  const t = clean(s);
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(t);
  if (iso) return iso[1];
  const y = ymd(t);
  return y ? `${y[0]}-${pad(y[1])}-${pad(y[2])}` : "";
}

/** Offset-aware timestamp, or a naive timestamp read as Pacific. */
export function parseTimestamp(s) {
  const t = clean(s);
  if (!t) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\s*([+-]\d{2}:?\d{2}|Z))?/.exec(t);
  if (m) {
    let off = m[7] || "";
    if (/^[+-]\d{4}$/.test(off)) off = `${off.slice(0, 3)}:${off.slice(3)}`;
    if (off) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}${off === "Z" ? "Z" : off}`).toISOString();
    return zonedIso(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0));
  }
  const y = ymd(t);
  if (!y) return null;
  const time = /(\d{1,2}:\d{2}(?::\d{2})?\s*[ap]m|\d{1,2}:\d{2}(?::\d{2})?)/i.exec(t);
  const [hh, mm, ss] = time ? parseTime(time[1]) : [12, 0, 0];
  return zonedIso(y[0], y[1], y[2], hh, mm, ss);
}

function combineDateTime(ds, ts) {
  const y = ymd(ds);
  if (!y) return null;
  const [hh, mm, ss] = parseTime(ts);
  return zonedIso(y[0], y[1], y[2], hh, mm, ss);
}

function plusHours(iso, hours) {
  return new Date(new Date(iso).getTime() + hours * 3600000).toISOString();
}

function todayPt(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function money(centsValue) {
  const sign = centsValue < 0 ? "-" : "";
  const abs = Math.abs(Math.round(centsValue));
  return `${sign}$${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
}

function methodOf(m) {
  const s = clean(m).toLowerCase();
  if (s.startsWith("check")) return "check";
  if (s === "cash") return "cash";
  if (s === "credit card" || s === "fieldpulse payment") return "card";
  return "other";
}

function mapInvoiceStatus(cs) {
  const s = clean(cs).toLowerCase();
  if (!s || s.startsWith("excluded")) return null;
  if (s.startsWith("void")) return "void";
  if (s.startsWith("paid")) return "paid";
  return "sent";
}

function linesMatch(lines, total) {
  const sum = lines.reduce((n, line) => n + Math.round(line.qty * line.unit_cents), 0);
  return sum === total;
}

function normalizeQty(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 1;
  return n === Math.trunc(n) ? Math.trunc(n) : n;
}

function loadExcluded(text) {
  const ids = new Set(EXCL_IDS);
  const emails = new Set();
  const phones = new Set();
  const names = new Set();
  const numbers = new Set();
  if (!text) return { ids, emails, phones, names, numbers };
  const rows = parseCsv(text);
  if (!rows.length) return { ids, emails, phones, names, numbers };
  let headerAt = 0;
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const cells = rows[i].map((c) => c.trim().toLowerCase());
    if (cells.some((c) => /customer|email|invoice|estimate|phone|name|^#?id$/.test(c))) {
      headerAt = i;
      break;
    }
  }
  const header = rows[headerAt].map((c) => c.trim());
  for (const cells of rows.slice(headerAt + 1)) {
    if (!cells.some((c) => c.trim())) continue;
    header.forEach((h, j) => {
      const v = clean(cells[j]);
      if (!v) return;
      const hk = h.toLowerCase();
      if (/email/.test(hk)) {
        const e = emailKey(v);
        if (e) emails.add(e);
      } else if (/phone|mobile/.test(hk)) {
        const p = phoneKey(v);
        if (p) phones.add(p);
      } else if (/invoice|estimate|work order/.test(hk)) {
        const n = fpId(v);
        if (n) numbers.add(n);
      } else if (/id|#/.test(hk)) {
        const n = fpId(v);
        if (n) ids.add(n);
      } else if (/name|customer/.test(hk)) names.add(v.toLowerCase());
    });
  }
  return { ids, emails, phones, names, numbers };
}

function isTestRecord(rec, excluded) {
  if (isTestName(rec.name, rec.tags)) return true;
  const id = fpId(rec.id) || String(rec.id ?? "").trim();
  if (id && (excluded.ids.has(id) || EXCL_IDS.has(id))) return true;
  if (rec.name && excluded.names.has(rec.name.trim().toLowerCase())) return true;
  const email = emailKey(rec.email);
  if (email && excluded.emails.has(email)) return true;
  return (rec.phones || []).some((p) => {
    const k = phoneKey(p);
    return k && excluded.phones.has(k);
  });
}

function rowExcluded(row, excluded, numberKey) {
  const name = clean(row.Customer || row["Customer name"] || "");
  const tags = `${row.Tags || ""} ${row["Customer Tags"] || ""}`;
  if (isTestName(name, tags)) return true;
  if (name && excluded.names.has(name.toLowerCase())) return true;
  const cid = fpId(row["Customer ID"] || row["Customer Id"] || "");
  if (cid && excluded.ids.has(cid)) return true;
  const n = fpId(row[numberKey] || "");
  if (n && excluded.numbers.has(n)) return true;
  return false;
}

function overlayStatus(rows, extra) {
  const by = new Map();
  for (const row of extra) {
    const n = fpId(row["Invoice #"]);
    if (n) by.set(n, row);
  }
  for (const row of rows) {
    const extraRow = by.get(fpId(row["Invoice #"]));
    if (!extraRow) continue;
    const status = clean(extraRow["Corrected status"]);
    if (status) row["Corrected status"] = status;
    const note = clean(extraRow.Note || extraRow["Correction / notes"]);
    if (note) {
      const prev = clean(row["Correction / notes"]);
      if (!prev.includes(note)) row["Correction / notes"] = [prev, note].filter(Boolean).join(" ");
    }
  }
}

function safeTable(text, key) {
  if (text == null) return { rows: [], missing: true, error: "" };
  try {
    return { rows: table(text, key), missing: false, error: "" };
  } catch (err) {
    return { rows: [], missing: false, error: err.message || String(err) };
  }
}

function takeFile(files, rel, key, report) {
  const parsed = safeTable(files[rel], key);
  report.files.push({
    file: rel,
    rows: parsed.rows.length,
    missing: parsed.missing,
    error: parsed.error,
    required: REQUIRED.has(rel),
  });
  if (parsed.error) report.errors.push(`${rel}: ${parsed.error}`);
  return parsed.rows;
}

function discountLine(title, amount) {
  const label = clean(title);
  return {
    description: `Discount${label ? ` (${label})` : ""}`,
    qty: 1,
    unit_cents: -cents(amount),
  };
}

/**
 * @param {Record<string, string | null>} files relative path → csv text, or null when the file is absent
 * @param {{ now?: Date }} [options]
 */
export function buildPlan(files, options = {}) {
  const now = options.now ?? new Date();
  const importedOn = todayPt(now);
  const report = { files: [], errors: [], ignored: files.ignored || [] };
  const excluded = loadExcluded(files["fieldpulse/fp-history-excluded-test.csv"]);
  if (files["fieldpulse/fp-history-excluded-test.csv"] == null) {
    report.files.push({ file: "fieldpulse/fp-history-excluded-test.csv", rows: 0, missing: true, error: "", required: false });
  } else {
    const raw = parseCsv(files["fieldpulse/fp-history-excluded-test.csv"]);
    report.files.push({ file: "fieldpulse/fp-history-excluded-test.csv", rows: Math.max(0, raw.length - 1), missing: false, error: "", required: false });
  }

  const hcpCustomers = takeFile(files, "hcp-customers.csv", "Display Name", report);
  const fpCustomers = takeFile(files, "fieldpulse/fp-customers.csv", "Customer Id", report);
  const fpDetailed = takeFile(files, "fieldpulse/fp-customers-detailed.csv", "#ID", report);
  const recs = [];
  let customerSkipped = 0;
  for (const h of hcpCustomers) {
    const street = [clean(h["Address_1 Street Line 1"]), clean(h["Address_1 Street Line 2"])].filter(Boolean).join(" ");
    const region = `${clean(h["Address_1 State"])} ${clean(h["Address_1 Postal Code"])}`.trim();
    const addr = [street, clean(h["Address_1 City"]), region].filter(Boolean).join(", ");
    const name = clean(h["Display Name"]) || `${clean(h["First Name"])} ${clean(h["Last Name"])}`.trim() || clean(h.Company);
    const rec = {
      src: "hcp",
      id: clean(h.ID),
      name,
      email: clean(h.Email),
      phone: clean(h["Mobile Number"]) || clean(h["Home Number"]) || clean(h["Work Number"]),
      phones: [clean(h["Mobile Number"]), clean(h["Home Number"]), clean(h["Work Number"])],
      address: addr,
      street,
      notes: clean(h.Notes),
      tags: h.Tags || "",
      company: clean(h.Company),
    };
    if (isTestRecord(rec, excluded)) { customerSkipped += 1; continue; }
    recs.push(rec);
  }
  const det = new Map(fpDetailed.map((x) => [fpId(x["#ID"]), x]));
  let fpCustomerRows = 0;
  for (const f of fpCustomers) {
    fpCustomerRows += 1;
    const i = fpId(f["Customer Id"]);
    if (!i) { customerSkipped += 1; continue; }
    const d = det.get(i) || {};
    let street = [clean(f["Address Line 1"]), clean(f["Address Line 2"])].filter(Boolean).join(" ");
    const region = `${clean(f.State)} ${clean(f["Zip Code"])}`.trim();
    let addr = [street, clean(f.City), region].filter(Boolean).join(", ");
    if (!street && clean(d["Location Address"])) street = addr = clean(d["Location Address"]);
    const name = clean(f["Display Name"]) || `${clean(f["First Name"])} ${clean(f["Last Name"])}`.trim() || clean(f["Company Name"]);
    const notes = [];
    if (clean(f.Notes)) notes.push(clean(f.Notes));
    for (const k of ["Customer Notes", "Customer Work Order Notes"]) {
      const v = clean(d[k]);
      if (v && !notes.includes(v)) notes.push(v);
    }
    const rec = {
      src: "fieldpulse",
      id: i,
      name,
      email: clean(f.Email) || clean(d["Customer Email"]),
      phone: clean(f["Phone Number"]) || clean(d["Customer Phone"]),
      phones: [clean(f["Phone Number"]), clean(f["Alternate Phone Number"]), clean(d["Customer Phone"]), clean(d["Customer Phone 2"])],
      address: addr,
      street,
      notes: notes.join("\n"),
      tags: `${f.Tags || ""} ${d["Customer Tags"] || ""}`,
      company: clean(f["Company Name"]),
    };
    if (isTestRecord(rec, excluded)) { customerSkipped += 1; continue; }
    recs.push(rec);
  }

  const parent = recs.map((_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const keys = new Map();
  recs.forEach((r, i) => {
    const ks = [];
    if (emailKey(r.email)) ks.push(`e:${emailKey(r.email)}`);
    for (const p of r.phones) if (phoneKey(p)) ks.push(`p:${phoneKey(p)}`);
    if (addrKey(r.street)) ks.push(`a:${addrKey(r.street)}`);
    for (const k of ks) {
      if (keys.has(k)) parent[find(i)] = find(keys.get(k));
      else keys.set(k, i);
    }
  });
  const clusters = new Map();
  recs.forEach((r, i) => {
    const root = find(i);
    if (!clusters.has(root)) clusters.set(root, []);
    clusters.get(root).push(r);
  });

  const customers = [];
  const byname = new Map();
  const byfp = new Map();
  const nameCollisions = [];
  let mergedRows = 0;
  for (const grp of clusters.values()) {
    grp.sort((a, b) => (a.src !== "hcp") - (b.src !== "hcp"));
    mergedRows += grp.length - 1;
    const first = (k) => grp.map((r) => r[k]).find(Boolean) || "";
    const notes = [];
    for (const r of grp) if (r.notes && !notes.includes(r.notes)) notes.push(r.notes);
    const srcs = grp.map((r) => `${r.src === "hcp" ? "Housecall Pro ID " : "FieldPulse #"}${r.id}`).join(", ");
    const c = {
      id: crypto.randomUUID(),
      name: grp[0].name,
      email: first("email"),
      phone: fmtPhone(first("phone")),
      address: first("address"),
      notes: [`Imported ${importedOn} from ${srcs}.`, ...notes].join("\n"),
      srcs: grp.map((r) => [r.src, r.id]),
    };
    customers.push(c);
    for (const r of grp) {
      const k = nameKey(r.name);
      if (k && byname.has(k) && byname.get(k) !== c.id) nameCollisions.push(r.name);
      if (k) byname.set(k, c.id);
      if (r.src === "fieldpulse") byfp.set(r.id, c.id);
    }
  }
  const cust = (name, fpcid) => {
    const id = fpcid && byfp.get(fpId(fpcid));
    if (id) return id;
    return byname.get(nameKey(name)) || null;
  };

  const prices = [];
  const seenPrice = new Set();
  let priceSource = 0;
  let priceSkipped = 0;
  const priceFiles = [
    ["hcp-pricebook-services.csv", "name", "Service"],
    ["hcp-pricebook-materials.csv", "name", "Material"],
    ["fieldpulse/fp-pricebook-services-reconstructed.csv", "Name", "Service"],
  ];
  for (const [rel, key, category] of priceFiles) {
    for (const row of takeFile(files, rel, key, report)) {
      priceSource += 1;
      const name = clean(row.name || row.Name);
      if (!name) { priceSkipped += 1; continue; }
      const k = nameKey(name);
      if (seenPrice.has(k)) { priceSkipped += 1; continue; }
      seenPrice.add(k);
      prices.push({
        id: crypto.randomUUID(),
        name,
        description: clean(row.description || row.Description),
        category,
        unit_cents: Math.max(0, cents(row.price || row.Price)),
        cost_cents: Math.max(0, cents(row.cost || row.Cost)),
      });
    }
  }

  const missing = [];
  const jobs = [];
  const hjob = new Map();
  let jobSource = 0;
  let jobSkipped = 0;
  for (const j of takeFile(files, "hcp-jobs.csv", "Job #", report)) {
    jobSource += 1;
    const n = fpId(j["Job #"]);
    const cid = cust(j["Customer name"]);
    if (!cid) { jobSkipped += 1; missing.push(["hcp job", n, j["Customer name"]]); continue; }
    const scheduled = clean(j["Job scheduled start date"]);
    const startRaw = j["Job scheduled start date"] || j["Job created date"];
    const startAt = parseTimestamp(startRaw);
    if (!startAt) { jobSkipped += 1; report.errors.push(`hcp-jobs.csv: could not read a date for job #${n}`); continue; }
    const stat = { completed: "completed", canceled: "canceled", cancelled: "canceled" }[clean(j["Job status"]).toLowerCase()] || "scheduled";
    const jb = {
      id: crypto.randomUUID(),
      customer_id: cid,
      title: clean(j["Job description"]) || `Job #${n}`,
      description: `Imported from Housecall Pro job #${n} (${j["Job status"]}${scheduled ? "" : ", no scheduled date; created date used"}). Job amount ${j["Job amount"]}, due ${j["Due amount"]}.`,
      address: clean(j.Address),
      status: stat,
      start_at: new Date(startAt).toISOString(),
      end_at: plusHours(startAt, 2),
      assigned_to: clean(j["Assigned employees"]).split(",")[0].trim(),
      src: ["hcp", n],
      amount: cents(j["Job amount"]),
    };
    jobs.push(jb);
    hjob.set(n, jb);
  }

  const wraw = new Map();
  for (const w of takeFile(files, "fieldpulse/fp-work-orders.csv", "#ID", report)) wraw.set(fpId(w["#ID"]), w);
  const fjob = new Map();
  for (const w of takeFile(files, "fieldpulse/fp-history-work-orders.csv", "Work order #", report)) {
    jobSource += 1;
    const n = clean(w["Work order #"]);
    const cid = cust(w.Customer);
    if (!cid) { jobSkipped += 1; missing.push(["fp wo", n, w.Customer]); continue; }
    const raw = wraw.get(fpId(n));
    let startAt = raw ? combineDateTime(raw["Start Date"], raw["Start Time"]) : null;
    let endAt = raw ? combineDateTime(raw["End Date"], raw["End Time"]) : null;
    if (!startAt) startAt = parseTimestamp(w.Start);
    if (!endAt) endAt = parseTimestamp(w.End);
    if (!startAt || !endAt) { jobSkipped += 1; report.errors.push(`fp-history-work-orders.csv: could not read dates for work order #${n}`); continue; }
    let desc = `Imported from FieldPulse work order #${n} (${w.Status}).`;
    if (w["Related invoices"]) desc += ` Related invoices: ${w["Related invoices"]}.`;
    if (clean(w.Notes)) desc += `\n${w.Notes}`;
    if (clean(w["Field notes"])) desc += `\n${w["Field notes"]}`;
    const jb = {
      id: crypto.randomUUID(),
      customer_id: cid,
      title: clean(w.Title) || `Work order #${n}`,
      description: desc,
      address: clean(w["Service address"]),
      status: clean(w.Status).toLowerCase() === "completed" ? "completed" : "scheduled",
      start_at: new Date(startAt).toISOString(),
      end_at: new Date(endAt).toISOString(),
      assigned_to: clean(w["Assigned team"]).split(",")[0].trim(),
      src: ["fp", n],
    };
    jobs.push(jb);
    for (const ri of String(w["Related invoices"] || "").match(/\d+/g) || []) fjob.set(ri, jb.id);
  }

  const historyInvoices = takeFile(files, "fieldpulse/fp-history-invoices.csv", "Invoice #", report).map((r) => ({ ...r }));
  overlayStatus(historyInvoices, takeFile(files, "fieldpulse/fp-history-outstanding.csv", "Invoice #", report));
  overlayStatus(historyInvoices, takeFile(files, "fieldpulse/fp-history-status-corrections.csv", "Invoice #", report));

  const items = takeFile(files, "fieldpulse/fp-invoice-items.csv", "Item Name", report);
  const itemsByInvoice = new Map();
  for (const x of items) {
    const id = fpId(x["Invoice ID#"]);
    if (!itemsByInvoice.has(id)) itemsByInvoice.set(id, []);
    itemsByInvoice.get(id).push(x);
  }

  const invoices = [];
  const excludedInvoices = [];
  const itemFallbacks = [];
  let invoiceSkipped = 0;
  const seenInvoiceNumbers = new Set();
  for (const i of historyInvoices) {
    const n = fpId(i["Invoice #"]);
    if (!n) { invoiceSkipped += 1; continue; }
    if (clean(i["Corrected status"]).toLowerCase().startsWith("excluded") || rowExcluded(i, excluded, "Invoice #")) {
      invoiceSkipped += 1;
      excludedInvoices.push(i);
      continue;
    }
    const cid = cust(i.Customer, i["Customer ID"]);
    if (!cid) { invoiceSkipped += 1; missing.push(["fp inv", n, i.Customer]); continue; }
    if (seenInvoiceNumbers.has(n)) { invoiceSkipped += 1; report.errors.push(`duplicate FieldPulse invoice #${n}`); continue; }
    seenInvoiceNumbers.add(n);
    const total = cents(i["Invoice total"]);
    const lines = (itemsByInvoice.get(n) || []).map((x) => ({
      description: clean(x["Item Name"]) + (clean(x["Item Description"]) ? ` — ${clean(x["Item Description"])}` : ""),
      qty: normalizeQty(clean(x["Item Quantity"]) || 1),
      unit_cents: cents(x["Unit Price"]),
    }));
    if (cents(i["Discount amount"])) lines.push(discountLine(i["Discount title"], i["Discount amount"]));
    const matched = linesMatch(lines, total) && lines.length;
    const priced = matched ? lines : [{ description: clean(i.Title) || "Service", qty: 1, unit_cents: total }];
    if (!matched && lines.length) itemFallbacks.push(n);
    const issued = dateOnly(i["Invoiced date"]) || dateOnly(String(i["Created (PT if timestamp)"] || "").slice(0, 10)) || dateOnly(i["Created (PT if timestamp)"]);
    const due = dateOnly(i["Due date"]) || issued;
    const correction = clean(i["Correction / notes"]);
    invoices.push({
      id: crypto.randomUUID(),
      customer_id: cid,
      job_id: fjob.get(n) || null,
      status: mapInvoiceStatus(i["Corrected status"]) || "sent",
      items: priced,
      issued_at: noonPt(issued) || noonPt("2020-01-01"),
      due_at: noonPt(due) || noonPt(issued) || noonPt("2020-01-01"),
      notes: `Imported from FieldPulse invoice #${n}${correction ? ` (${correction})` : ""}.${clean(i["Invoice notes"]) ? `\n${i["Invoice notes"]}` : ""}`,
      src: ["fp", n],
      number: Number(n),
      total,
      origin: "fp",
      qbo_hash: "imported",
    });
  }
  const hcpInvoiceRows = takeFile(files, "hcp-invoices.csv", "Invoice #", report);
  let invoiceMerged = 0;
  const hcpKept = [];
  for (const h of hcpInvoiceRows) {
    const n = fpId(h["Invoice #"]);
    if (!n) { invoiceSkipped += 1; continue; }
    if (isTestName(h["Customer name"] || "")) { invoiceSkipped += 1; continue; }
    if (rowExcluded(h, excluded, "Invoice #")) { invoiceSkipped += 1; continue; }
    const jb = hjob.get(fpId(h["Job #"]));
    const ref = /fieldpulse invoice #(\d+)/i.exec(`${jb?.title || ""} ${jb?.description || ""}`);
    const refNum = ref ? ref[1] : "";
    const fpHit = invoices.find((v) => v.origin === "fp" && String(v.number) === refNum);
    const excludedHit = !fpHit && refNum ? excludedInvoices.find((row) => fpId(row["Invoice #"]) === refNum && !rowExcluded(row, excluded, "Invoice #") && !isTestName(row.Customer || "")) : null;
    let target = fpHit;
    if (!target && excludedHit) {
      const revived = reviveInvoice(excludedHit, cust, fjob, itemsByInvoice, h);
      if (revived && !seenInvoiceNumbers.has(String(revived.number))) {
        seenInvoiceNumbers.add(String(revived.number));
        invoices.push(revived);
        target = revived;
        invoiceSkipped -= 1;
      }
    }
    if (target) {
      invoiceMerged += 1;
      if (!target.job_id && jb) target.job_id = jb.id;
      const extra = ` Same work as Housecall Pro invoice #${n} (job #${h["Job #"]}), which was not imported separately.`;
      if (!target.notes.includes(extra.trim())) target.notes += extra;
      target.hcpPayment = {
        amount_cents: (jb ? jb.amount : 0) - cents(h["Amount due"]),
        method: "card",
        paid_at: target.issued_at,
      };
      if (jb && target.total === 0 && jb.amount) target.total = jb.amount;
      continue;
    }
    const cid = cust(h["Customer name"]);
    // The history file may have dropped the FieldPulse copy. Keep that number anyway.
    if (refNum && cid && jb && !seenInvoiceNumbers.has(refNum) && !excluded.numbers.has(refNum)) {
      const total = jb.amount;
      const lines = (itemsByInvoice.get(refNum) || []).map((x) => ({
        description: clean(x["Item Name"]) + (clean(x["Item Description"]) ? ` — ${clean(x["Item Description"])}` : ""),
        qty: normalizeQty(clean(x["Item Quantity"]) || 1),
        unit_cents: cents(x["Unit Price"]),
      }));
      const issuedDt = parseTimestamp(h["Latest send date"]) || jb.start_at;
      const due = cents(h["Amount due"]);
      seenInvoiceNumbers.add(refNum);
      invoiceMerged += 1;
      hcpKept.push({
        id: crypto.randomUUID(),
        customer_id: cid,
        job_id: jb.id,
        status: clean(h["Invoice status"]).toLowerCase() === "paid" ? "paid" : "sent",
        items: linesMatch(lines, total) && lines.length ? lines : [{ description: clean(jb.title) || "Service", qty: 1, unit_cents: total }],
        issued_at: new Date(issuedDt).toISOString(),
        due_at: new Date(parseTimestamp(h["Due date"]) || issuedDt).toISOString(),
        notes: `Imported from FieldPulse invoice #${refNum}. Same work as Housecall Pro invoice #${n} (job #${h["Job #"]}), which was not imported separately.`,
        src: ["fp", refNum],
        number: Number(refNum),
        total,
        origin: "fp",
        qbo_hash: "imported",
        hcpPayment: total - due > 0 ? { amount_cents: total - due, method: "card", paid_at: new Date(issuedDt).toISOString() } : null,
      });
      continue;
    }
    if (!cid || !jb) { invoiceSkipped += 1; missing.push(["hcp inv", n, h["Customer name"], `job ${h["Job #"]}`]); continue; }
    if (seenInvoiceNumbers.has(n)) {
      invoiceMerged += 1;
      continue;
    }
    seenInvoiceNumbers.add(n);
    const total = jb.amount;
    const due = cents(h["Amount due"]);
    const issuedDt = parseTimestamp(h["Latest send date"]) || jb.start_at;
    const dueDt = parseTimestamp(h["Due date"]) || issuedDt;
    const number = Number(n);
    hcpKept.push({
      id: crypto.randomUUID(),
      customer_id: cid,
      job_id: jb.id,
      status: clean(h["Invoice status"]).toLowerCase() === "paid" ? "paid" : "sent",
      items: [{ description: jb.title, qty: 1, unit_cents: total }],
      issued_at: new Date(issuedDt).toISOString(),
      due_at: new Date(dueDt).toISOString(),
      notes: `Imported from Housecall Pro invoice #${n} (job #${h["Job #"]}).`,
      src: ["hcp", n],
      number,
      total,
      origin: "hcp",
      qbo_hash: "imported",
      hcpPayment: total - due > 0 ? {
        amount_cents: total - due,
        method: /fieldpulse invoice #1177/i.test(jb.title) ? "card" : "other",
        paid_at: new Date(issuedDt).toISOString(),
      } : null,
    });
  }
  invoices.push(...hcpKept);
  invoices.sort((a, b) => a.number - b.number);

  const payments = [];
  let paymentSource = 0;
  let paymentSkipped = 0;
  const fpinv = new Map(invoices.filter((v) => v.origin === "fp" || v.revived).map((v) => [String(v.number), v]));
  for (const inv of invoices) fpinv.set(String(inv.number), inv);
  for (const p of takeFile(files, "fieldpulse/fp-history-payments.csv", "Payment #", report)) {
    paymentSource += 1;
    const parent = fpId(p["Parent invoice"]);
    const inv = fpinv.get(parent);
    if (!inv || inv.origin === "hcp") {
      paymentSkipped += 1;
      continue;
    }
    const amount = cents(p.Amount);
    if (amount <= 0) { paymentSkipped += 1; continue; }
    payments.push({
      invoice_id: inv.id,
      amount_cents: amount,
      method: methodOf(p.Method),
      paid_at: noonPt(String(p["Date (PT if timestamp)"] || "").slice(0, 10)) || inv.issued_at,
      src: ["fp", clean(p["Payment #"])],
    });
  }
  for (const o of takeFile(files, "fieldpulse/fp-payments-outside-fieldpulse.csv", "invoice_id", report)) {
    paymentSource += 1;
    if (clean(o.status).toLowerCase() !== "paid") { paymentSkipped += 1; continue; }
    const inv = fpinv.get(fpId(o.invoice_id));
    if (!inv) { paymentSkipped += 1; continue; }
    const amount = cents(o.amount);
    if (amount <= 0) { paymentSkipped += 1; continue; }
    payments.push({
      invoice_id: inv.id,
      amount_cents: amount,
      method: "other",
      paid_at: inv.issued_at,
      src: ["fp-outside", fpId(o.invoice_id)],
    });
  }
  for (const inv of invoices) {
    if (!inv.hcpPayment || inv.hcpPayment.amount_cents <= 0) continue;
    const already = payments.filter((p) => p.invoice_id === inv.id).reduce((n, p) => n + p.amount_cents, 0);
    if (already > 0) continue;
    paymentSource += 1;
    payments.push({
      invoice_id: inv.id,
      amount_cents: inv.hcpPayment.amount_cents,
      method: inv.hcpPayment.method,
      paid_at: inv.hcpPayment.paid_at,
      src: ["hcp", String(inv.number)],
    });
  }

  const estimates = [];
  let estimateSource = 0;
  let estimateSkipped = 0;
  const estStatus = { sent: "sent", accepted: "approved", completed: "approved", lost: "declined", rejected: "declined", draft: "draft" };
  const seenEstimateNumbers = new Set();
  for (const e of takeFile(files, "fieldpulse/fp-history-estimates.csv", "Estimate #", report)) {
    estimateSource += 1;
    const n = fpId(e["Estimate #"]);
    if (!n) { estimateSkipped += 1; continue; }
    if (clean(e["Test / exclude"]) || rowExcluded(e, excluded, "Estimate #")) { estimateSkipped += 1; continue; }
    const cid = cust(e.Customer, e["Customer ID"]);
    if (!cid) { estimateSkipped += 1; missing.push(["fp est", n, e.Customer]); continue; }
    if (seenEstimateNumbers.has(n)) { estimateSkipped += 1; continue; }
    seenEstimateNumbers.add(n);
    const issued = dateOnly(e["Estimate date"]) || dateOnly(String(e["Created (PT if timestamp)"] || "").slice(0, 10));
    const lines = [{ description: clean(e.Title) || "Estimate", qty: 1, unit_cents: cents(e["Estimate total"]) + cents(e["Discount amount"]) }];
    if (cents(e["Discount amount"])) lines.push(discountLine(e["Discount title"], e["Discount amount"]));
    const status = estStatus[clean(e.Status).toLowerCase()] || "sent";
    const accepted = status === "approved" && clean(e["Accepted date"]) ? noonPt(String(e["Accepted date"]).slice(0, 10)) : null;
    estimates.push({
      id: crypto.randomUUID(),
      customer_id: cid,
      title: clean(e.Title) || "Estimate",
      status,
      items: lines,
      issued_at: noonPt(issued) || noonPt("2020-01-01"),
      valid_until: noonPt(e["Expiration date"]) || noonPt(issued) || noonPt("2020-01-01"),
      accepted_at: accepted,
      notes: `Imported from FieldPulse estimate #${n} (${e.Status}).${clean(e["Estimate notes"]) ? `\n${e["Estimate notes"]}` : ""}`,
      src: n,
      number: Number(n),
      total: cents(e["Estimate total"]),
    });
  }
  estimates.sort((a, b) => a.number - b.number);

  const invoiceNext = invoices.length ? Math.max(...invoices.map((v) => v.number)) + 1 : null;
  const countStatus = (s) => invoices.filter((v) => v.status === s).length;
  const summary = {
    customers: customers.length,
    customerSource: hcpCustomers.length + fpCustomerRows,
    customerSkipped,
    customerMerged: mergedRows,
    customerBoth: customers.filter((c) => new Set(c.srcs.map(([s]) => s)).size === 2).length,
    customerHcp: customers.filter((c) => c.srcs.every(([s]) => s === "hcp")).length,
    customerFp: customers.filter((c) => c.srcs.every(([s]) => s === "fieldpulse")).length,
    nameCollisions,
    prices: prices.length,
    priceSource,
    priceSkipped,
    jobs: jobs.length,
    jobSource,
    jobSkipped,
    estimates: estimates.length,
    estimateSource,
    estimateSkipped,
    estimateTotal: estimates.reduce((n, v) => n + v.total, 0),
    invoices: invoices.length,
    invoiceSource: historyInvoices.length + hcpInvoiceRows.length,
    invoiceSkipped,
    invoiceMerged,
    invoiceStatus: { paid: countStatus("paid"), sent: countStatus("sent"), void: countStatus("void") },
    invoiceTotal: invoices.reduce((n, v) => n + v.total, 0),
    payments: payments.length,
    paymentSource,
    paymentSkipped,
    paymentTotal: payments.reduce((n, p) => n + p.amount_cents, 0),
    invoiceNext,
    missing,
    itemFallbacks,
  };
  return { customers, prices, jobs, estimates, invoices, payments, summary, report };
}

function reviveInvoice(i, cust, fjob, itemsByInvoice, hcp) {
  const n = fpId(i["Invoice #"]);
  const cid = cust(i.Customer, i["Customer ID"]);
  if (!n || !cid) return null;
  const total = cents(i["Invoice total"]) || (hcp ? cents(hcp["Job amount"]) : 0);
  const lines = (itemsByInvoice.get(n) || []).map((x) => ({
    description: clean(x["Item Name"]) + (clean(x["Item Description"]) ? ` — ${clean(x["Item Description"])}` : ""),
    qty: normalizeQty(clean(x["Item Quantity"]) || 1),
    unit_cents: cents(x["Unit Price"]),
  }));
  if (cents(i["Discount amount"])) lines.push(discountLine(i["Discount title"], i["Discount amount"]));
  const priced = linesMatch(lines, total) && lines.length ? lines : [{ description: clean(i.Title) || "Service", qty: 1, unit_cents: total }];
  const issued = dateOnly(i["Invoiced date"]) || dateOnly(String(i["Created (PT if timestamp)"] || "").slice(0, 10));
  const due = dateOnly(i["Due date"]) || issued;
  const fromOriginal = mapInvoiceStatus(i["Original status"]) || mapInvoiceStatus(i.Status);
  const fromHcp = clean(hcp?.["Invoice status"]).toLowerCase() === "paid" ? "paid" : null;
  return {
    id: crypto.randomUUID(),
    customer_id: cid,
    job_id: fjob.get(n) || null,
    status: fromOriginal || fromHcp || (cents(i["Amount due (corrected)"] || i["Amount due (FieldPulse)"]) === 0 ? "paid" : "sent"),
    items: priced,
    issued_at: noonPt(issued) || noonPt("2020-01-01"),
    due_at: noonPt(due) || noonPt(issued) || noonPt("2020-01-01"),
    notes: `Imported from FieldPulse invoice #${n}${clean(i["Correction / notes"]) ? ` (${clean(i["Correction / notes"])})` : ""}.${clean(i["Invoice notes"]) ? `\n${i["Invoice notes"]}` : ""}`,
    src: ["fp", n],
    number: Number(n),
    total,
    origin: "fp",
    revived: true,
    qbo_hash: "imported",
  };
}

export function formatReport(plan) {
  const s = plan.summary;
  const lines = ["C&C Plumbing import", ""];
  lines.push("Per file");
  for (const f of plan.report.files) {
    if (f.missing) lines.push(`  ${f.file}: MISSING${f.required ? " (required)" : ""}`);
    else if (f.error) lines.push(`  ${f.file}: ${f.error}`);
    else lines.push(`  ${f.file}: ${f.rows} source rows`);
  }
  if (plan.report.ignored?.length) {
    lines.push("", "Ignored (not books of record)");
    for (const name of plan.report.ignored) lines.push(`  ${name}: present, not imported`);
  }
  lines.push(
    "",
    "Customers",
    `  source rows: ${s.customerSource}`,
    `  skipped: ${s.customerSkipped}`,
    `  merged: ${s.customerMerged}`,
    `  to insert: ${s.customers}`,
    `  housecall+fieldpulse: ${s.customerBoth}, housecall only: ${s.customerHcp}, fieldpulse only: ${s.customerFp}`,
    "",
    "Price book",
    `  source rows: ${s.priceSource}`,
    `  skipped: ${s.priceSkipped}`,
    `  to insert: ${s.prices}`,
    "",
    "Jobs",
    `  source rows: ${s.jobSource}`,
    `  skipped: ${s.jobSkipped}`,
    `  to insert: ${s.jobs}`,
    "",
    "Estimates",
    `  source rows: ${s.estimateSource}`,
    `  skipped: ${s.estimateSkipped}`,
    `  to insert: ${s.estimates}`,
    `  total: ${money(s.estimateTotal)}`,
    "",
    "Invoices",
    `  source rows: ${s.invoiceSource}`,
    `  skipped: ${s.invoiceSkipped}`,
    `  merged: ${s.invoiceMerged}`,
    `  to insert: ${s.invoices}`,
    `  paid: ${s.invoiceStatus.paid}  open: ${s.invoiceStatus.sent}  void: ${s.invoiceStatus.void}`,
    `  total: ${money(s.invoiceTotal)}`,
    "",
    "Payments",
    `  source rows: ${s.paymentSource}`,
    `  skipped: ${s.paymentSkipped}`,
    `  to insert: ${s.payments}`,
    `  total: ${money(s.paymentTotal)}`,
    "",
    `invoice_next: ${s.invoiceNext ?? "(no invoices)"}`,
  );
  if (s.missing.length) {
    lines.push("", `Missing customer on ${s.missing.length} records:`);
    for (const row of s.missing.slice(0, 20)) lines.push(`  ${row.join(" | ")}`);
  }
  if (s.nameCollisions.length) lines.push("", `Name collisions: ${s.nameCollisions.slice(0, 10).join(", ")}`);
  if (s.itemFallbacks.length) lines.push("", `Invoice item fallback: ${s.itemFallbacks.join(", ")}`);
  lines.push("", "Known C&C import: 116 customers, 194 price book items, 37 jobs, 83 estimates ($134,284.98), 96 invoices ($68,776.06; 93 paid / 2 open / 1 void), 95 payments ($67,094.46).");
  return lines.join("\n");
}

function listIgnored(root) {
  const dirs = [root];
  const fp = join(root, "fieldpulse");
  if (existsSync(fp)) dirs.push(fp);
  const found = [];
  for (const dir of dirs) {
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith(".csv")) continue;
      if (IGNORED_NAMES.has(name) || /^fp-invoices.*\.csv$/i.test(name)) {
        found.push(dir === root ? name : `fieldpulse/${name}`);
      }
    }
  }
  return found;
}

export function readExportFiles(root) {
  const files = { ignored: listIgnored(root) };
  const fpDir = existsSync(join(root, "fieldpulse")) ? join(root, "fieldpulse") : root;
  for (const name of ROOT_FILES) {
    const p = join(root, name);
    files[name] = existsSync(p) ? readFileSync(p, "utf8") : null;
  }
  for (const name of FP_FILES) {
    const p = join(fpDir, name);
    files[`fieldpulse/${name}`] = existsSync(p) ? readFileSync(p, "utf8") : null;
  }
  return files;
}

async function applyImport(plan, businessId) {
  const url = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to apply.");
  if (!/^[0-9a-f-]{36}$/i.test(businessId)) throw new Error("IMPORT_BUSINESS_ID must be the owner's uuid.");
  const rest = async (path, method, body) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} ${res.status} ${text.slice(0, 500)}`);
    return text ? JSON.parse(text) : null;
  };
  const existing = await rest(`customers?owner_id=eq.${businessId}&select=id&limit=1`, "GET");
  if (Array.isArray(existing) && existing.length) throw new Error("account already has customers");
  const insertAll = async (tableName, rows) => {
    for (let i = 0; i < rows.length; i += 80) await rest(tableName, "POST", rows.slice(i, i + 80));
  };
  await insertAll("customers", plan.customers.map((c) => ({
    id: c.id, owner_id: businessId, name: c.name, email: c.email, phone: c.phone, address: c.address, notes: c.notes,
  })));
  await insertAll("price_items", plan.prices.map((p) => ({
    id: p.id, owner_id: businessId, name: p.name, description: p.description, category: p.category, unit_cents: p.unit_cents, cost_cents: p.cost_cents,
  })));
  await insertAll("jobs", plan.jobs.map((j) => ({
    id: j.id, owner_id: businessId, customer_id: j.customer_id, title: j.title, description: j.description, address: j.address,
    status: j.status, start_at: j.start_at, end_at: j.end_at, assigned_to: j.assigned_to,
  })));
  await insertAll("invoices", plan.invoices.map((v) => ({
    id: v.id, owner_id: businessId, number: v.number, customer_id: v.customer_id, job_id: v.job_id, status: v.status,
    items: v.items, tax_rate: 0, issued_at: v.issued_at, due_at: v.due_at, notes: v.notes, qbo_hash: "imported",
  })));
  await insertAll("estimates", plan.estimates.map((v) => ({
    id: v.id, owner_id: businessId, number: v.number, customer_id: v.customer_id, title: v.title, status: v.status,
    items: v.items, tax_rate: 0, issued_at: v.issued_at, valid_until: v.valid_until, accepted_at: v.accepted_at, notes: v.notes,
  })));
  await insertAll("payments", plan.payments.map((p) => ({
    owner_id: businessId, invoice_id: p.invoice_id, amount_cents: p.amount_cents, method: p.method, paid_at: p.paid_at,
  })));
  for (const v of plan.invoices) {
    if (v.status === "paid") continue;
    await rest(`invoices?id=eq.${v.id}&owner_id=eq.${businessId}`, "PATCH", { status: v.status });
  }
  if (plan.summary.invoiceNext != null) {
    await rest(`business?owner_id=eq.${businessId}`, "PATCH", { invoice_next: plan.summary.invoiceNext });
  }
  console.log(`Inserted ${plan.customers.length} customers, ${plan.prices.length} price items, ${plan.jobs.length} jobs, ${plan.estimates.length} estimates, ${plan.invoices.length} invoices, ${plan.payments.length} payments. invoice_next=${plan.summary.invoiceNext}.`);
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : "";
}

async function main() {
  const dir = arg("--dir");
  if (!dir) {
    console.log("Pass --dir <unzipped export>. Add --apply only after the dry run looks right.");
    process.exit(1);
  }
  const plan = buildPlan(readExportFiles(dir));
  console.log(formatReport(plan));
  if (!process.argv.includes("--apply")) {
    console.log("\nDry run only. Re-run with --apply, IMPORT_BUSINESS_ID, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY to write.");
    return;
  }
  const blocking = plan.report.files.filter((f) => f.required && (f.missing || f.error));
  if (blocking.length) throw new Error(`Missing or unreadable: ${blocking.map((f) => f.file).join(", ")}`);
  if (plan.report.errors.length) throw new Error(plan.report.errors.join("\n"));
  const businessId = process.env.IMPORT_BUSINESS_ID ?? "";
  if (!businessId) throw new Error("Set IMPORT_BUSINESS_ID to the owner's uuid.");
  await applyImport(plan, businessId);
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
