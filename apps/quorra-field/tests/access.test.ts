import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ACCESS, canAccess, isManager, ROUTE_FEATURE, type Feature, type RoleAccess } from "../src/lib/access.ts";
import type { Role } from "../src/lib/types.ts";
import { isOwnerOrManager } from "../supabase/functions/_shared/roles.ts";

const ALL: Feature[] = ["money", "calendar", "jobs", "customers", "leads", "estimates", "invoices", "pricebook", "templates", "import", "plans", "purchase_orders", "team", "timesheets", "reports", "settings", "billing"];

test("owner sees every screen and billing stays owner-only", () => {
  for (const feature of ALL) assert.equal(canAccess("Owner", feature), true);
  for (const role of ["Manager", "Office", "Sales", "Technician"] as Role[]) {
    assert.equal(canAccess(role, "billing"), false);
    assert.equal(canAccess(role, "billing", { [role]: ALL }), false);
    assert.equal(canAccess(role, "billing", null, ALL), false);
  }
});

test("default roles match the screens the database policies mirror", () => {
  assert.deepEqual(ACCESS.Technician, ["calendar", "jobs", "customers"]);
  assert.equal(canAccess("Technician", "invoices"), false);
  assert.equal(canAccess("Technician", "estimates"), false);
  assert.equal(canAccess("Technician", "money"), false);
  assert.equal(canAccess("Technician", "customers"), true);
  assert.equal(canAccess("Technician", "jobs"), true);

  assert.equal(canAccess("Sales", "estimates"), true);
  assert.equal(canAccess("Sales", "invoices"), false);
  assert.equal(canAccess("Office", "invoices"), true);
  assert.equal(canAccess("Office", "money"), false);
  assert.equal(canAccess("Manager", "invoices"), true);
  assert.equal(canAccess("Manager", "settings"), true);
  assert.equal(canAccess("Manager", "billing"), false);
});

test("role_access and a personal list replace the default", () => {
  const custom: RoleAccess = { Technician: ["calendar", "jobs"] };
  assert.equal(canAccess("Technician", "customers", custom), false);
  assert.equal(canAccess("Technician", "jobs", custom), true);
  assert.equal(canAccess("Technician", "invoices", custom, ["invoices"]), true);
  assert.equal(canAccess("Technician", "jobs", custom, []), false);
  assert.equal(canAccess("Manager", "invoices", { Manager: ["jobs"] }), false);
});

test("jobs and calendar are feature gated, and export is manager-only", () => {
  assert.equal(ROUTE_FEATURE["/jobs"], "jobs");
  assert.equal(ROUTE_FEATURE["/calendar"], "calendar");
  assert.equal(ROUTE_FEATURE["/invoices"], "invoices");
  assert.equal(ROUTE_FEATURE["/export"], undefined);
  assert.equal(isManager("Owner"), true);
  assert.equal(isManager("Manager"), true);
  assert.equal(isManager("Technician"), false);
  assert.equal(isManager("Office"), false);
  assert.equal(isManager("Sales"), false);
});

test("export and invites accept the account owner or an owner/manager role", () => {
  assert.equal(isOwnerOrManager("owner", "owner", null), true);
  assert.equal(isOwnerOrManager("owner", "owner", "Technician"), true);
  assert.equal(isOwnerOrManager("member", "owner", "Owner"), true);
  assert.equal(isOwnerOrManager("member", "owner", "Manager"), true);
  assert.equal(isOwnerOrManager("member", "owner", "Technician"), false);
  assert.equal(isOwnerOrManager("member", "owner", "Office"), false);
  assert.equal(isOwnerOrManager("member", "owner", null), false);
  assert.equal(isOwnerOrManager("", "owner", "Owner"), true);
  assert.equal(isOwnerOrManager("", "", "Technician"), false);
});

test("the field app viewport keeps the device fit and allows pinch zoom", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const viewport = /name="viewport" content="([^"]+)"/.exec(html)?.[1] ?? "";
  assert.equal(viewport, "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content");
});

test("the role migration gates the restricted tables and leaves invite acceptance on its functions", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0057_role_feature_rls.sql", import.meta.url), "utf8");
  for (const table of ["invoices", "estimates", "customers", "leads", "jobs"]) {
    assert.match(sql, new RegExp(`create policy "read ${table}"`));
  }
  assert.match(sql, /can_feature\('invoices'\)/);
  assert.match(sql, /can_feature\('estimates'\)/);
  assert.match(sql, /can_feature\('customers'\)/);
  assert.match(sql, /is_manager\(\)/);
  assert.match(sql, /can_any\(array\['jobs', 'calendar', 'import'\]\)/);
  assert.match(sql, /create policy "read invites"/);
  assert.match(sql, /accept_invite\(\)/);
  assert.doesNotMatch(sql, /coalesce\(auth\.jwt\(\) -> 'user_metadata'/);
});
