import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canAccess, isManager } from "../src/lib/access.ts";
import { accessReady, guardDecision, showNavItem, sidebarRoleLine } from "../src/lib/accessGate.ts";

const pending = { live: true, membershipSettled: false, directorySettled: false, isStaff: false };

test("a direct visit waits instead of rendering the default Owner role", () => {
  const ready = accessReady(pending);
  assert.equal(ready, false);
  // Export would be allowed for Owner. That default must not open the screen.
  assert.equal(guardDecision(ready, isManager("Owner")), "wait");
  assert.equal(guardDecision(ready, canAccess("Owner", "invoices")), "wait");
  assert.equal(sidebarRoleLine(ready, "Owner", "tech@example.com"), "tech@example.com");
  assert.equal(sidebarRoleLine(ready, "Owner", ""), "");
  assert.equal(showNavItem({ roleReady: ready, loading: true, locked: false, managerOnly: true, isManager: true }), false);
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: false, feature: "billing", allowed: true }), false);
});

test("the account owner is allowed as soon as membership settles, before the directory loads", () => {
  const ready = accessReady({ live: true, membershipSettled: true, directorySettled: false, isStaff: false });
  assert.equal(ready, true);
  assert.equal(guardDecision(ready, isManager("Owner")), "allow");
  assert.equal(guardDecision(ready, canAccess("Owner", "billing")), "allow");
  assert.equal(sidebarRoleLine(ready, "Owner", "owner@example.com"), "Owner · owner@example.com");
  assert.equal(showNavItem({ roleReady: ready, loading: true, locked: false, managerOnly: true, isManager: true }), false);
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: false, managerOnly: true, isManager: true }), true);
});

test("staff stay on the loading state until custom access has loaded, then restricted routes redirect", () => {
  const waiting = accessReady({ live: true, membershipSettled: true, directorySettled: false, isStaff: true });
  assert.equal(waiting, false);
  assert.equal(guardDecision(waiting, isManager("Technician")), "wait");
  assert.equal(guardDecision(waiting, canAccess("Technician", "jobs")), "wait");

  const ready = accessReady({ live: true, membershipSettled: true, directorySettled: true, isStaff: true });
  assert.equal(guardDecision(ready, isManager("Technician")), "redirect");
  assert.equal(guardDecision(ready, isManager("Manager")), "allow");
  assert.equal(guardDecision(ready, canAccess("Technician", "invoices")), "redirect");
  assert.equal(guardDecision(ready, canAccess("Technician", "jobs")), "allow");
  assert.equal(guardDecision(ready, canAccess("Technician", "invoices", null, ["invoices"])), "allow");
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: false, managerOnly: true, isManager: false }), false);
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: false, feature: "invoices", allowed: false }), false);
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: false, feature: "jobs", allowed: true }), true);
  assert.equal(sidebarRoleLine(ready, "Technician", "tech@example.com"), "Technician · tech@example.com");
});

test("offline and demo sessions wait for local data, then enforce the viewed role", () => {
  assert.equal(accessReady({ live: false, membershipSettled: false, directorySettled: false, isStaff: false }), false);
  const ready = accessReady({ live: false, membershipSettled: false, directorySettled: true, isStaff: false });
  assert.equal(guardDecision(ready, isManager("Technician")), "redirect");
  assert.equal(guardDecision(ready, isManager("Owner")), "allow");
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: true, feature: "billing", allowed: true }), true);
  assert.equal(showNavItem({ roleReady: ready, loading: false, locked: true, managerOnly: true, isManager: true }), false);
});

test("guarded routes and the sidebar wait on the role helper instead of rendering while loading", () => {
  const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../src/components/Layout.tsx", import.meta.url), "utf8");
  assert.match(app, /guardDecision\(roleReady, allowed\)/);
  assert.match(app, /guardDecision\(roleReady, isManager\(me\.role\)\)/);
  assert.match(app, /if \(!roleReady\) return <Spinner \/>/);
  assert.doesNotMatch(app, /loading \|\| isManager\(me\.role\)/);
  assert.doesNotMatch(app, /loading \|\| needed\.length/);
  assert.match(layout, /showNavItem\(/);
  assert.match(layout, /sidebarRoleLine\(roleReady, me\.role, me\.email\)/);
});
