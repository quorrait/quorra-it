import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { addrKey, buildPlan, formatReport, isTestName, noonPt, readExportFiles, table } from "../scripts/import-cc-plumbing.mjs";

test("the real header is the row that contains the key column", () => {
  const items = [
    ",,,,,,,,,,,,,,,,,,,,,Location,,,,,,,,,,Location,,,,,,,,,,,,",
    "Item Name,Item Description,Item Quantity,Unit Cost,Unit Price,Invoice ID#",
    "Service Call Fee,-,1,$0,$78.00,#1177",
  ].join("\n");
  const rows = table(items, "Item Name");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]["Item Name"], "Service Call Fee");
  assert.equal(rows[0]["Item Description"], "-");
  assert.equal(rows[0]["Invoice ID#"], "#1177");
  assert.equal(rows[0]["Unit Price"], "$78.00");

  const payments = ["||||||||||||||", "Company,#ID,Amount,Method", "158249,#1085,$78.00,FieldPulse Payment"].join("\n");
  const pay = table(payments, "#ID");
  assert.equal(pay.length, 1);
  assert.equal(pay[0]["#ID"], "#1085");
  assert.equal(pay[0].Amount, "$78.00");

  const history = [
    "Payment #,Date (PT if timestamp),Customer,Amount,Method,Parent invoice",
    "1085,2026-11-10 01:13 AM,Rose Olsen,78,FieldPulse Payment,1177",
    "1084,2026-11-10 01:13 AM,Patrick,700,Other,1175",
  ].join("\n");
  assert.equal(table(history, "Payment #").length, 2);

  const projects = ["\n#ID,Name,Customer\n"].join("");
  assert.equal(table(projects, "#ID").length, 0);
});

test("street keys ignore state and zip and abbreviate the street", () => {
  assert.equal(addrKey("12 Oak Street"), "12 oak st");
  assert.equal(addrKey("12 Oak Street, Lincoln, CA 95648"), addrKey("12 Oak Street Lincoln"));
  assert.equal(isTestName("Test Customer"), true);
  assert.equal(isTestName("Stay Co", "vip, Test Account"), true);
  assert.equal(isTestName("Stay Co"), false);
});

function fixtureFiles() {
  return {
    "hcp-customers.csv": [
      "Display Name,First Name,Last Name,Company,ID,Email,Mobile Number,Home Number,Work Number,Address_1 Street Line 1,Address_1 Street Line 2,Address_1 City,Address_1 State,Address_1 Postal Code,Notes,Tags",
      "Rose Olsen,Rose,Olsen,,h-rose,rose@example.com,(530) 748-5659,,,5130 Firehouse Road,,Placerville,CA,95667,HCP note,",
      "Ada Heating,Ada,Heating,,h-ada,ada@example.com,(916) 555-0100,,,12 Oak Street,,Lincoln,CA,95648,,",
      "Test Customer,Test,Customer,,h-test,t@example.com,(916) 555-0199,,,1 Test Way,,Lincoln,CA,95648,,Test Account",
    ].join("\n"),
    "fieldpulse/fp-customers.csv": [
      "Customer Id,Display Name,First Name,Last Name,Company Name,Email,Phone Number,Alternate Phone Number,Address Line 1,Address Line 2,City,State,Zip Code,Notes,Tags",
      "19307134,Rose O.,Rose,Olsen,,Rose@example.com,(530) 748-5659,,5130 Firehouse Rd,,Placerville,CA,95667,FP note,",
      "18011797,Leak Detectives,,,,leak@example.com,9165550101,,99 Pine Street,,Lincoln,CA,95648,,",
      "14384343,Kept Co,,,,kept@example.com,9165550188,,88 Elm Street,,Lincoln,CA,95648,,",
      "200,Oak House,,,,oak@example.com,,,12 Oak Street,,Lincoln,CA,95648,,",
    ].join("\n"),
    "fieldpulse/fp-customers-detailed.csv": [
      "#ID,Location Address,Customer Notes,Customer Email,Customer Phone,Customer Phone 2,Customer Tags,Customer Work Order Notes",
      "19307134,,,,,,,Gate code 12",
    ].join("\n"),
    "hcp-pricebook-services.csv": [
      "name,description,price,cost",
      "Drain clear,Clear a drain,$185.00,40",
      "Service Call / Diagnostic,Visit,$75.00,",
    ].join("\n"),
    "hcp-pricebook-materials.csv": [
      "name,description,price,cost",
      "Wax ring,Ring,12.50,2",
      "Drain clear,dup,10,1",
    ].join("\n"),
    "fieldpulse/fp-pricebook-services-reconstructed.csv": [
      "Name,Description,Price,Cost",
      "Drain clear,again,75,",
      "Toilet Unclog (Auger),Clear,$150.00,",
      "No Price Item,,",
    ].join("\n"),
    "hcp-jobs.csv": [
      "Job #,Customer name,Job description,Job status,Job scheduled start date,Job created date,Address,Assigned employees,Job amount,Due amount",
      "4,Rose Olsen,FieldPulse Invoice #1177,completed,2026-11-10 19:06:02 -0800,,5130 Firehouse Road,\"Matthew Cater, Nathaniel\",$78.00,$0.00",
      "5,Ada Heating,Water heater,completed,2026-06-05 15:10:00,,12 Oak Street,Matthew Cater,$100.00,$40.00",
      "9,Nobody,Missing,scheduled,2026-06-05 15:10:00,,x,A,$10.00,$0.00",
    ].join("\n"),
    "fieldpulse/fp-work-orders.csv": [
      "#ID,Start Date,Start Time,End Date,End Time",
      "1014,6/5/2026,12:00 PM,6/5/2026,3:00 PM",
    ].join("\n"),
    "fieldpulse/fp-history-work-orders.csv": [
      "Work order #,Customer,Title,Status,Start,End,Assigned team,Service address,Related invoices,Notes,Field notes",
      "1014,Leak Detectives,Leak repair,Completed,2026-06-05 12:00 PM,2026-06-05 03:00 PM,\"Matthew Cater, Nathaniel\",99 Pine Street,1165,Bring parts,",
    ].join("\n"),
    "fieldpulse/fp-history-invoices.csv": [
      "Invoice #,Customer,Customer ID,Title,Corrected status,Invoice total,Discount title,Discount amount,Invoiced date,Due date,Created (PT if timestamp),Invoice notes,Correction / notes",
      "1177,Rose Olsen,19307134,Rose Olsen - Invoice,Paid,78,,,2026-11-10,2026-11-10,2026-11-10 07:04 PM PDT,Scope,",
      "1165,Leak Detectives,18011797,Leak Detectives - Invoice,Paid,150,,,2026-10-24,2026-11-08,2026-10-24 08:29 AM PDT,,",
      "1050,Ada Heating,,Water heater,Paid,100,Friends,15,2026-06-05,2026-06-05,,,",
      "1170,Ada Heating,,Overpay,Paid,350,,,2026-11-02,2026-11-02,,,",
      "1041,Leak Detectives,18011797,Voided call,Void,20,,,2026-05-01,2026-05-01,,,",
      "1171,Jason,,Jason - Invoice,Paid,350,,,2026-11-01,2026-11-01,,,",
      "9999,Test Customer,,Test,Paid,10,,,2026-11-01,2026-11-01,,,",
    ].join("\n"),
    "fieldpulse/fp-history-status-corrections.csv": [
      "Invoice #,Customer,Invoice total,Original status,Corrected status,Note",
      "1165,Leak Detectives,150,Paid,Sent — outstanding,Still open",
    ].join("\n"),
    "fieldpulse/fp-history-outstanding.csv": [
      "Invoice #,Customer,Corrected status,Correction / notes",
      "1165,Leak Detectives,Sent — outstanding,Only remaining open",
      ",,,",
    ].join("\n"),
    "fieldpulse/fp-invoice-items.csv": [
      ",,,,,,,,,,,,,,,,,,,,,Location,,,,,,,,,,Location,,,,,,,,,,,,",
      "Item Name,Item Description,Item Quantity,Unit Price,Invoice ID#",
      "Service Call Fee,-,1,$78.00,#1177",
      "Labor,Extra,2,$50.00,#1165",
      "Water heater,-,1,$115.00,#1050",
    ].join("\n"),
    "hcp-invoices.csv": [
      "Invoice #,Job #,Customer name,Amount due,Latest send date,Due date,Invoice status",
      "3,4,Rose Olsen,$0.00,2026-11-10 19:06:02 -0800,2026-11-10 19:06:02 -0800,paid",
      "5,5,Ada Heating,$40.00,2026-06-05 15:10:00 -0700,2026-06-20 15:10:00 -0700,paid",
      "8,9,Nobody,$0.00,2026-06-05 15:10:00 -0700,,sent",
    ].join("\n"),
    "fieldpulse/fp-history-payments.csv": [
      "Payment #,Date (PT if timestamp),Customer,Amount,Method,Parent invoice,Parent invoice status (FieldPulse)",
      "1085,2026-11-10 01:13 AM,Rose Olsen,78,FieldPulse Payment,1177,Paid",
      "1086,2026-11-01 01:13 AM,Jason,364,Other,1171,Paid",
      "2000,2026-06-05 01:00 PM,Ada,50,Check,1050,Paid",
      "2010,2026-11-02 02:00 PM,Ada,364,Other,1170,Paid",
    ].join("\n"),
    "fieldpulse/fp-payments-outside-fieldpulse.csv": [
      "invoice_id,customer,amount,status,note",
      "1165,Leak Detectives,50,Paid,partial",
      "1042,Nobody,150,Unpaid,no",
    ].join("\n"),
    "fieldpulse/fp-history-estimates.csv": [
      "Estimate #,Customer,Customer ID,Title,Status,Estimate total,Discount amount,Discount title,Estimate date,Expiration date,Accepted date,Estimate notes,Test / exclude,Created (PT if timestamp)",
      "1057,Leak Detectives,18011797,Leak repair,Accepted,450,0,,2026-06-01,2026-07-01,2026-06-02,Note,,",
      "1058,Test Customer,,Test est,Sent,10,0,,2026-06-01,,,,,,yes",
      "1174,Ada Heating,,Water heater,Sent,115,15,Friends,2026-06-05,2026-07-05,,,",
    ].join("\n"),
    "fieldpulse/fp-history-excluded-test.csv": [
      "Customer ID,Name,Email",
      "14384343,Kept Co,kept@example.com",
    ].join("\n"),
  };
}

test("cleaned history keeps original numbers and FieldPulse wins a duplicate Housecall Pro invoice", () => {
  const plan = buildPlan(fixtureFiles(), { now: new Date("2026-12-07T20:00:00Z") });
  const s = plan.summary;
  assert.equal(s.customers, 3);
  assert.equal(s.customerSkipped, 2);
  assert.equal(s.customerMerged, 2);
  const rose = plan.customers.find((c) => c.name === "Rose Olsen");
  assert.ok(rose);
  assert.equal(rose.phone, "(530) 748-5659");
  assert.equal(rose.srcs.length, 2);
  assert.ok(rose.notes.includes("Gate code 12"));
  assert.equal(plan.customers.some((c) => c.name === "Test Customer" || c.name === "Kept Co"), false);
  assert.equal(plan.customers.some((c) => c.name === "Ada Heating"), true);

  assert.equal(s.prices, 5);
  assert.equal(plan.prices.find((p) => p.name === "Wax ring").category, "Material");
  assert.equal(plan.prices.find((p) => p.name === "Drain clear").unit_cents, 18500);
  assert.equal(plan.prices.find((p) => p.name === "Drain clear").category, "Service");
  assert.equal(plan.prices.find((p) => p.name === "No Price Item").unit_cents, 0);

  assert.equal(s.jobs, 3);
  assert.equal(s.jobSkipped, 1);
  const leakJob = plan.jobs.find((j) => j.title === "Leak repair");
  assert.equal(leakJob.status, "completed");
  assert.equal(leakJob.assigned_to, "Matthew Cater");

  assert.equal(plan.invoices.some((v) => v.number === 3), false);
  assert.equal(plan.invoices.some((v) => v.number >= 100001), false);
  const fp = plan.invoices.find((v) => v.number === 1177);
  assert.ok(fp);
  assert.equal(fp.total, 7800);
  assert.equal(fp.status, "paid");
  assert.equal(fp.qbo_hash, "imported");
  assert.equal(fp.qbo_id, undefined);
  assert.equal(fp.items[0].description, "Service Call Fee");
  assert.equal(fp.items[0].unit_cents, 7800);
  assert.ok(fp.notes.includes("Housecall Pro invoice #3"));
  assert.equal(fp.job_id, plan.jobs.find((j) => j.title === "FieldPulse Invoice #1177").id);
  assert.equal(new Date(fp.issued_at).toISOString(), "2026-11-10T20:00:00.000Z");

  const hcp = plan.invoices.find((v) => v.number === 5);
  assert.equal(hcp.total, 10000);
  assert.notEqual(hcp.total, 4000);
  assert.equal(hcp.items[0].unit_cents, 10000);

  const open = plan.invoices.find((v) => v.number === 1165);
  assert.equal(open.status, "sent");
  assert.equal(open.items.length, 1);
  assert.equal(open.items[0].unit_cents, 15000);
  assert.equal(plan.invoices.find((v) => v.number === 1041).status, "void");

  const discounted = plan.invoices.find((v) => v.number === 1050);
  assert.equal(discounted.items.at(-1).description, "Discount (Friends)");
  assert.equal(discounted.items.at(-1).unit_cents, -1500);
  assert.equal(discounted.items[0].unit_cents, 11500);

  const over = plan.payments.find((p) => p.amount_cents === 36400);
  assert.ok(over);
  assert.ok(over.amount_cents > plan.invoices.find((v) => v.number === 1170).total);
  const rosePay = plan.payments.filter((p) => p.invoice_id === fp.id);
  assert.equal(rosePay.length, 1);
  assert.equal(rosePay[0].amount_cents, 7800);
  assert.equal(rosePay[0].method, "card");
  assert.equal(plan.payments.find((p) => p.invoice_id === hcp.id).amount_cents, 6000);

  assert.equal(s.invoiceNext, 1178);
  assert.deepEqual(s.invoiceStatus, { paid: 4, sent: 1, void: 1 });

  const est = plan.estimates.find((e) => e.number === 1174);
  assert.equal(est.status, "sent");
  assert.equal(est.items[0].unit_cents, 13000);
  assert.equal(est.items[1].unit_cents, -1500);
  assert.equal(plan.estimates.find((e) => e.number === 1057).status, "approved");
  assert.equal(plan.estimates.some((e) => e.number >= 100001), false);
  assert.equal(s.estimates, 2);

  const text = formatReport(plan);
  assert.match(text, /fieldpulse\/fp-invoice-items\.csv: \d+ source rows/);
  assert.match(text, /skipped:/);
  assert.match(text, /merged:/);
  assert.match(text, /to insert:/);
  assert.equal(noonPt("2026-06-05"), "2026-06-05T12:00:00-07:00");
});

test("a Housecall Pro duplicate keeps the FieldPulse number when history omitted that invoice", () => {
  const files = fixtureFiles();
  files["fieldpulse/fp-history-invoices.csv"] = files["fieldpulse/fp-history-invoices.csv"]
    .split("\n")
    .filter((line) => !line.startsWith("1177,"))
    .join("\n");
  const plan = buildPlan(files);
  assert.equal(plan.invoices.some((v) => v.number === 3), false);
  const fp = plan.invoices.find((v) => v.number === 1177);
  assert.ok(fp);
  assert.equal(fp.origin, "fp");
  assert.equal(fp.total, 7800);
  assert.equal(fp.qbo_hash, "imported");
  assert.equal(plan.payments.filter((p) => p.invoice_id === fp.id).length, 1);
});

test("dry run ignores fp-invoices globs and prints source rows", () => {
  const root = mkdtempSync(join(tmpdir(), "cc-import-"));
  const fp = join(root, "fieldpulse");
  mkdirSync(fp);
  const files = fixtureFiles();
  for (const [rel, text] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text);
  }
  writeFileSync(join(fp, "fp-invoices-list.csv"), "Number,Status,Customer,Amount\n888888,Paid,Rose Olsen,99999\n");
  writeFileSync(join(fp, "fp-invoices.csv"), "\n#ID,Status,Customer,Invoice Total\n888888,Paid,Rose Olsen,99999\n");
  const loaded = readExportFiles(root);
  assert.ok(loaded.ignored.some((name) => name.includes("fp-invoices-list.csv")));
  const plan = buildPlan(loaded);
  assert.equal(plan.invoices.some((v) => v.number === 888888), false);
  const script = fileURLToPath(new URL("../scripts/import-cc-plumbing.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, "--dir", root], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /fp-invoices-list\.csv: present, not imported/);
  assert.match(run.stdout, /source rows/);
  assert.match(run.stdout, /to insert: 6/);
  assert.equal(run.stdout.includes("888888"), false);
});
