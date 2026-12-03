import assert from "node:assert/strict";
import { test } from "node:test";
import { dedupeCustomers, isTestName, readCustomer, readPrice } from "../scripts/import-cc-plumbing.mjs";

const open = { ids: new Set<string>(), emails: new Set<string>(), phones: new Set<string>() };

test("customers from Housecall Pro and FieldPulse merge on email, phone, or address", () => {
  const hcp = readCustomer({
    "Display Name": "Ada Heating",
    Email: "ada@example.com",
    "Mobile Number": "(916) 555-0100",
    "Service Address": "12 Oak Street, Lincoln, CA 95648",
    "Customer ID": "h1",
  }, "hcp");
  const fpEmail = readCustomer({ name: "Ada H.", email: "Ada@example.com", phone: "" }, "fieldpulse");
  const fpPhone = readCustomer({ name: "Different Label", mobile: "9165550101", address: "99 Pine St, Lincoln CA" }, "fieldpulse");
  const fpAddress = readCustomer({ customer: "Oak House", street: "12 Oak Street", city: "Lincoln", state: "CA", zip: "95648" }, "fieldpulse");
  const { kept, skipped } = dedupeCustomers([hcp, fpEmail, fpPhone, fpAddress], open);
  assert.equal(skipped.length, 0);
  assert.equal(kept.length, 2);
  const ada = kept.find((c) => c.email.toLowerCase() === "ada@example.com");
  assert.ok(ada);
  assert.equal(ada.sources.length, 3);
  assert.equal(ada.phone.includes("555-0100") || ada.phone.includes("5550100") || ada.phone.includes("(916)"), true);
});

test("test customers and the excluded history file are skipped", () => {
  const rows = [
    readCustomer({ name: "Test Customer", email: "t@example.com" }, "hcp"),
    readCustomer({ name: "Real Shop", email: "real@example.com", tags: "Test Account" }, "fieldpulse"),
    readCustomer({ name: "Kept Co", email: "kept@example.com", id: "drop-me" }, "hcp"),
    readCustomer({ name: "Stay Co", email: "stay@example.com" }, "hcp"),
  ];
  const excluded = { ids: new Set(["drop-me"]), emails: new Set<string>(), phones: new Set<string>() };
  const { kept, skipped } = dedupeCustomers(rows, excluded);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].name, "Stay Co");
  assert.equal(skipped.length, 3);
  assert.equal(isTestName("Test Customer"), true);
  assert.equal(isTestName("Stay Co", "vip, Test Account"), true);
});

test("price book rows need a name and a price, and materials stay materials", () => {
  assert.equal(readPrice({ Service: "Drain clear", Price: "$185.00", Cost: "40" }, "Service")?.unit_cents, 18500);
  assert.equal(readPrice({ Material: "Wax ring", "Unit Price": "12.50" }, "Material")?.category, "Material");
  assert.equal(readPrice({ name: "No price" }, "Service"), null);
});
