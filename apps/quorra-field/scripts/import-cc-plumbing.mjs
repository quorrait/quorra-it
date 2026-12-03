/**
 * Import C&C Plumbing Pros (Matt Cater) from Housecall Pro and FieldPulse exports.
 *
 * Dry-run is the default. Nothing is written unless you pass --apply.
 * Do not point this at production until Matt's account exists and you have
 * checked the dry-run counts.
 *
 * Expected folder (the unzipped export):
 *   hcp-customers.csv
 *   hcp-jobs.csv
 *   hcp-invoices.csv
 *   hcp-pricebook-services.csv
 *   hcp-pricebook-materials.csv
 *   hcp-team.txt                  (not imported; logins are not created)
 *   fieldpulse/fp-customers.csv
 *   fieldpulse/fp-customers-detailed.csv
 *   fieldpulse/fp-work-orders.csv
 *   fieldpulse/fp-estimates.csv
 *   fieldpulse/fp-invoices*.csv
 *   fieldpulse/fp-invoice-items.csv
 *   fieldpulse/fp-payments.csv
 *   fieldpulse/fp-payments-outside-fieldpulse.csv
 *   fieldpulse/fp-history-excluded-test.csv
 *   fieldpulse/fp-history-*.csv   (not imported; the excluded file drops test rows)
 *   fieldpulse/fp-pricebook-services-reconstructed.csv
 *   fieldpulse/fp-users.csv       (not imported)
 *   fieldpulse/fp-projects.csv    (imported as jobs when a customer and title are present)
 *
 * Customers are merged across both products when they share an email, a
 * 10-digit phone, or a normalized street address. The in-app CSV importer
 * only skips a later file when the email or the name already exists. It does
 * not match on phone or address, and it does not merge two files by itself.
 *
 * Usage:
 *   node scripts/import-cc-plumbing.mjs --dir /path/to/unzipped
 *   IMPORT_BUSINESS_ID=<owner uuid> SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
 *     node scripts/import-cc-plumbing.mjs --dir /path/to/unzipped --apply
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

export function parseCsv(text) {
  const out = [];
  let row = [], cur = "", q = false;
  const t = String(text ?? "").replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; }
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((x) => x.trim() !== "")) out.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) out.push(row);
  return out;
}

const fold = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function phoneKey(s) {
  const d = String(s ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return d.slice(1);
  return d.length >= 10 ? d.slice(-10) : "";
}

export function emailKey(s) {
  const e = String(s ?? "").trim().toLowerCase();
  return e.includes("@") ? e : "";
}

export function addressKey(s) {
  const a = String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return a.length >= 8 ? a : "";
}

export function isTestName(name, tags = "") {
  const n = String(name ?? "").trim().toLowerCase();
  const tag = String(tags ?? "").toLowerCase();
  if (n === "test customer" || n === "test account") return true;
  if (/\btest account\b/.test(tag)) return true;
  return false;
}

function pick(row, ...names) {
  for (const name of names) {
    const want = fold(name);
    for (const [key, value] of Object.entries(row)) {
      if (fold(key) === want && String(value ?? "").trim()) return String(value).trim();
    }
  }
  return "";
}

function rowObject(headers, cells) {
  const o = {};
  headers.forEach((h, i) => { o[h] = cells[i] ?? ""; });
  return o;
}

export function table(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const headers = rows[0];
  return rows.slice(1).map((cells) => rowObject(headers, cells));
}

function joinAddress(row) {
  const street = pick(row, "street", "address 1", "address_1", "address1", "service street", "address", "service address", "billing address", "street address");
  const city = pick(row, "city");
  const state = pick(row, "state");
  const zip = pick(row, "zip", "postal code", "zip code");
  const extra = [city, state, zip].filter((part) => part && !street.toLowerCase().includes(part.toLowerCase()));
  return [street, ...extra].filter(Boolean).join(", ");
}

function customerName(row) {
  const direct = pick(row, "display name", "full name", "customer name", "customer", "name", "company", "company name");
  if (direct) return direct;
  const first = pick(row, "first name", "firstname");
  const last = pick(row, "last name", "lastname");
  return [first, last].filter(Boolean).join(" ").trim();
}

export function readCustomer(row, source) {
  const name = customerName(row);
  const tags = pick(row, "tags", "customer tags", "labels", "tag");
  const id = pick(row, "customer id", "id", "customer_id", "uuid");
  return {
    source,
    id,
    name,
    email: pick(row, "email", "e-mail", "email address", "emails"),
    phone: pick(row, "mobile number", "mobile", "phone", "phone number", "cell", "home number", "work number"),
    address: joinAddress(row),
    notes: pick(row, "notes", "note", "memo"),
    tags,
  };
}

export function dedupeCustomers(list, excluded) {
  const kept = [];
  const skipped = [];
  for (const raw of list) {
    const email = emailKey(raw.email);
    const phone = phoneKey(raw.phone);
    const address = addressKey(raw.address);
    const id = String(raw.id ?? "").trim().toLowerCase();
    if (isTestName(raw.name, raw.tags) || (id && excluded.ids.has(id)) || (email && excluded.emails.has(email)) || (phone && excluded.phones.has(phone))) {
      skipped.push(raw);
      continue;
    }
    if (!raw.name?.trim()) { skipped.push(raw); continue; }
    const match = kept.find((c) =>
      (email && emailKey(c.email) === email)
      || (phone && phoneKey(c.phone) === phone)
      || (address && addressKey(c.address) === address));
    if (!match) {
      kept.push({ ...raw, sources: [`${raw.source}${id ? ":" + id : ""}`] });
      continue;
    }
    match.sources.push(`${raw.source}${id ? ":" + id : ""}`);
    if (!match.email && raw.email) match.email = raw.email;
    if (!match.phone && raw.phone) match.phone = raw.phone;
    if (!match.address && raw.address) match.address = raw.address;
    if (raw.notes && !match.notes.includes(raw.notes)) match.notes = [match.notes, raw.notes].filter(Boolean).join("\n");
  }
  return { kept, skipped };
}

function cents(s) {
  const n = parseFloat(String(s ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function readPrice(row, category) {
  const name = pick(row, "name", "service", "item", "material", "product", "item name", "product/service name");
  const price = pick(row, "price", "unit price", "rate", "sales price", "customer price", "amount");
  if (!name || !/\d/.test(price)) return null;
  return {
    name,
    description: pick(row, "description", "details"),
    category,
    unit_cents: Math.max(0, cents(price)),
    cost_cents: Math.max(0, cents(pick(row, "cost", "unit cost", "purchase cost"))),
  };
}

function loadCsvFiles(dir, names) {
  const found = [];
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    if (!names.some((p) => (p instanceof RegExp ? p.test(name) : name === p))) continue;
    if (!name.endsWith(".csv")) continue;
    found.push({ name, rows: table(readFileSync(join(dir, name), "utf8")) });
  }
  return found;
}

export function readJob(row, source) {
  const customer = pick(row, "customer", "customer name", "client", "name");
  const title = pick(row, "title", "job title", "job", "description", "service", "work order", "summary");
  const date = pick(row, "date", "start date", "scheduled", "scheduled start", "start", "day");
  if (!customer || !title || !date) return null;
  return {
    source,
    id: pick(row, "job #", "job number", "id", "work order id", "work order #"),
    customer, title, date,
    time: pick(row, "time", "start time"),
    address: joinAddress(row),
    assigned_to: pick(row, "assigned to", "technician", "tech", "assigned employees"),
    status: pick(row, "status") || "completed",
    notes: pick(row, "notes", "instructions"),
  };
}

export function readInvoice(row, source) {
  const number = pick(row, "number", "invoice", "invoice #", "invoice number", "invoice_number", "no.");
  const customer = pick(row, "customer", "customer name", "name", "client");
  const date = pick(row, "date", "invoice date", "issued", "created");
  const total = pick(row, "total", "amount", "invoice total", "total amount");
  if (!number || !customer || !date || !/\d/.test(total)) return null;
  return {
    source, number, customer, date,
    due: pick(row, "due", "due date") || date,
    total_cents: Math.max(0, cents(total)),
    paid_cents: Math.max(0, cents(pick(row, "paid", "amount paid", "payments", "paid amount"))),
    description: pick(row, "description", "memo", "service") || `${source} invoice ${number}`,
    outside: false,
  };
}

export function loadExport(root) {
  const fp = existsSync(join(root, "fieldpulse")) ? join(root, "fieldpulse") : root;
  const customers = [];
  for (const file of ["hcp-customers.csv"]) {
    const p = join(root, file);
    if (existsSync(p)) for (const row of table(readFileSync(p, "utf8"))) customers.push(readCustomer(row, "hcp"));
  }
  for (const file of loadCsvFiles(fp, ["fp-customers.csv", "fp-customers-detailed.csv"])) {
    for (const row of file.rows) customers.push(readCustomer(row, "fieldpulse"));
  }
  const excluded = { ids: new Set(), emails: new Set(), phones: new Set() };
  for (const file of loadCsvFiles(fp, [/^fp-history-excluded-test\.csv$/])) {
    for (const row of file.rows) {
      const id = pick(row, "id", "customer id", "customer_id", "work order id", "invoice id");
      if (id) excluded.ids.add(id.toLowerCase());
      const email = emailKey(pick(row, "email", "email address"));
      if (email) excluded.emails.add(email);
      const phone = phoneKey(pick(row, "phone", "mobile"));
      if (phone) excluded.phones.add(phone);
    }
  }
  const prices = [];
  const priceFiles = [
    [join(root, "hcp-pricebook-services.csv"), "Service"],
    [join(root, "hcp-pricebook-materials.csv"), "Material"],
    [join(fp, "fp-pricebook-services-reconstructed.csv"), "Service"],
  ];
  for (const [path, category] of priceFiles) {
    if (!existsSync(path)) continue;
    for (const row of table(readFileSync(path, "utf8"))) {
      const item = readPrice(row, category);
      if (item) prices.push(item);
    }
  }
  const seenPrice = new Set();
  const priceBook = prices.filter((p) => {
    const key = fold(p.name) + "|" + p.unit_cents;
    if (seenPrice.has(key)) return false;
    seenPrice.add(key);
    return true;
  });
  const jobs = [];
  for (const [path, source] of [[join(root, "hcp-jobs.csv"), "hcp"], [join(fp, "fp-work-orders.csv"), "fieldpulse"], [join(fp, "fp-projects.csv"), "fieldpulse-project"]]) {
    if (!existsSync(path)) continue;
    for (const row of table(readFileSync(path, "utf8"))) {
      const job = readJob(row, source);
      if (job && !isTestName(job.customer) && !excluded.ids.has(String(job.id).toLowerCase())) jobs.push(job);
    }
  }
  const invoices = [];
  if (existsSync(join(root, "hcp-invoices.csv"))) {
    for (const row of table(readFileSync(join(root, "hcp-invoices.csv"), "utf8"))) {
      const inv = readInvoice(row, "hcp");
      if (inv && !isTestName(inv.customer)) invoices.push(inv);
    }
  }
  for (const file of loadCsvFiles(fp, [/^fp-invoices.*\.csv$/])) {
    for (const row of file.rows) {
      const inv = readInvoice(row, "fieldpulse");
      if (inv && !isTestName(inv.customer)) invoices.push(inv);
    }
  }
  const estimates = [];
  const estPath = join(fp, "fp-estimates.csv");
  if (existsSync(estPath)) {
    for (const row of table(readFileSync(estPath, "utf8"))) {
      const customer = pick(row, "customer", "customer name", "name");
      const title = pick(row, "title", "name", "summary", "description") || "Estimate";
      const total = pick(row, "total", "amount", "estimate total");
      if (!customer || isTestName(customer) || !/\d/.test(total)) continue;
      estimates.push({
        source: "fieldpulse",
        number: pick(row, "number", "estimate #", "estimate number") || String(estimates.length + 1),
        customer, title,
        date: pick(row, "date", "estimate date", "created") || "2020-01-01",
        total_cents: Math.max(0, cents(total)),
        status: /approv|won|accept/i.test(pick(row, "status")) ? "approved" : "sent",
      });
    }
  }
  const payments = [];
  for (const [path, outside] of [[join(fp, "fp-payments.csv"), false], [join(fp, "fp-payments-outside-fieldpulse.csv"), true]]) {
    if (!existsSync(path)) continue;
    for (const row of table(readFileSync(path, "utf8"))) {
      const invoice = pick(row, "invoice", "invoice #", "invoice number");
      const amount = pick(row, "amount", "payment", "total", "paid");
      if (!invoice) continue;
      payments.push({ invoice, amount_cents: Math.max(0, cents(amount)), outside, method: outside ? "other" : "other" });
    }
  }
  return { customers: dedupeCustomers(customers, excluded), priceBook, jobs, invoices, estimates, payments, root, fp };
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : "";
}

async function applyImport(plan, businessId) {
  const url = (process.env.SUPABASE_URL ?? "").replace(/\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to apply.");
  const rest = async (path, method, body, prefer) => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: prefer ?? "return=representation",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  };
  const note = (sources) => `Imported for C&C Plumbing Pros. Sources: ${sources.join(", ")}`;
  const byName = new Map();
  for (const c of plan.customers.kept) {
    const saved = await rest("customers", "POST", {
      owner_id: businessId,
      name: c.name,
      phone: c.phone ?? "",
      email: c.email ?? "",
      address: c.address ?? "",
      notes: [note(c.sources), c.notes].filter(Boolean).join("\n"),
    });
    const row = Array.isArray(saved) ? saved[0] : saved;
    byName.set(c.name.trim().toLowerCase(), row.id);
  }
  const customerId = (name) => byName.get(String(name ?? "").trim().toLowerCase());
  for (const p of plan.priceBook) await rest("price_items", "POST", { owner_id: businessId, ...p }, "return=minimal");
  for (const job of plan.jobs) {
    const id = customerId(job.customer);
    if (!id) continue;
    const start = new Date(`${job.date.slice(0, 10)}T09:00:00`);
    if (Number.isNaN(start.getTime())) continue;
    await rest("jobs", "POST", {
      owner_id: businessId, customer_id: id, title: job.title, description: job.notes || `Imported ${job.source} ${job.id}`,
      address: job.address || "", status: /complete|paid|closed/i.test(job.status) ? "completed" : "scheduled",
      start_at: start.toISOString(), end_at: new Date(start.getTime() + 2 * 3600_000).toISOString(), assigned_to: job.assigned_to || "",
    }, "return=minimal");
  }
  let n = 100000;
  for (const est of plan.estimates) {
    const id = customerId(est.customer);
    if (!id) continue;
    n += 1;
    const issued = new Date(`${est.date.slice(0, 10)}T12:00:00`);
    await rest("estimates", "POST", {
      owner_id: businessId, customer_id: id, number: n, title: est.title, status: est.status,
      items: [{ description: est.title, qty: 1, unit_cents: est.total_cents }], tax_rate: 0,
      issued_at: Number.isNaN(issued.getTime()) ? new Date().toISOString() : issued.toISOString(),
      valid_until: Number.isNaN(issued.getTime()) ? new Date().toISOString() : issued.toISOString(),
      notes: `Imported FieldPulse estimate ${est.number}`,
    }, "return=minimal");
  }
  const invoiceIds = new Map();
  for (const inv of plan.invoices) {
    const id = customerId(inv.customer);
    if (!id) continue;
    n += 1;
    const issued = new Date(`${inv.date.slice(0, 10)}T12:00:00`);
    const saved = await rest("invoices", "POST", {
      owner_id: businessId, customer_id: id, number: n, job_id: null, status: "sent", qbo_hash: "imported",
      items: [{ description: `${inv.description} (${inv.source} #${inv.number})`, qty: 1, unit_cents: inv.total_cents }],
      tax_rate: 0, issued_at: Number.isNaN(issued.getTime()) ? new Date().toISOString() : issued.toISOString(),
      due_at: Number.isNaN(issued.getTime()) ? new Date().toISOString() : issued.toISOString(),
    });
    const row = Array.isArray(saved) ? saved[0] : saved;
    invoiceIds.set(String(inv.number).trim().toLowerCase(), { id: row.id, total: inv.total_cents, paid: inv.paid_cents });
    if (inv.paid_cents > 0) {
      await rest("payments", "POST", { owner_id: businessId, invoice_id: row.id, amount_cents: Math.min(inv.total_cents, inv.paid_cents), method: "other" }, "return=minimal");
    }
  }
  for (const pay of plan.payments) {
    const inv = invoiceIds.get(String(pay.invoice).trim().toLowerCase());
    if (!inv) continue;
    const amount = pay.amount_cents > 0 ? pay.amount_cents : (pay.outside ? Math.max(0, inv.total - inv.paid) : 0);
    if (amount <= 0) continue;
    await rest("payments", "POST", { owner_id: businessId, invoice_id: inv.id, amount_cents: Math.min(amount, inv.total), method: "other" }, "return=minimal");
    if (pay.outside) inv.paid = inv.total;
  }
}

function main() {
  const dir = arg("--dir");
  if (!dir) {
    console.log("Pass --dir <unzipped export>. Add --apply only after the dry run looks right.");
    process.exit(1);
  }
  const plan = loadExport(dir);
  console.log(JSON.stringify({
    customers: plan.customers.kept.length,
    skipped: plan.customers.skipped.length,
    priceBook: plan.priceBook.length,
    jobs: plan.jobs.length,
    estimates: plan.estimates.length,
    invoices: plan.invoices.length,
    payments: plan.payments.length,
    outsidePayments: plan.payments.filter((p) => p.outside).length,
    sample: plan.customers.kept.slice(0, 5).map((c) => ({ name: c.name, email: c.email, phone: c.phone, sources: c.sources })),
  }, null, 2));
  if (!process.argv.includes("--apply")) {
    console.log("Dry run only. Re-run with --apply, IMPORT_BUSINESS_ID, SUPABASE_URL, and SUPABASE_SERVICE_ROLE_KEY to write.");
    return;
  }
  const businessId = process.env.IMPORT_BUSINESS_ID ?? "";
  if (!businessId) throw new Error("Set IMPORT_BUSINESS_ID to the owner's uuid.");
  return applyImport(plan, businessId);
}

const invoked = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (invoked && process.argv[1].includes("import-cc-plumbing")) main();
