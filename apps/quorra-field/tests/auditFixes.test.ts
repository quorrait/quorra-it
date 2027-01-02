import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const functionsDir = new URL("../supabase/functions/", import.meta.url);
const config = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");

const PUBLIC_JWT_OFF = [
  "account-lifecycle", "billing-checkout", "billing-webhook", "book-create", "book-view",
  "calendar-feed", "contact-request", "gcal-callback", "lead-intake", "login", "manage-plan",
  "membership-checkout", "membership-portal", "portal-pay", "portal-report", "portal-view",
  "qbo-callback", "quote-respond", "quote-view", "send-reminders", "signup-checkout",
  "signup-complete", "stripe-webhook",
];

const SIGNED_IN_JWT_ON = [
  "billing-card", "billing-change", "billing-history", "billing-portal", "booking-action", "cancel-feedback",
  "create-checkout", "delete-account", "export-data", "gcal-auth-url", "gcal-calendars",
  "gcal-sync", "house-view", "hub", "integration-request", "job-assigned", "job-reschedule",
  "membership-manage", "qbo-accounts", "qbo-auth-url", "qbo-import", "qbo-sync-invoice",
  "quo-connect", "quo-sync-contact", "send-customer-text", "send-document", "send-invite",
  "send-nudge", "send-push", "send-test-email", "stripe-connect-branding", "stripe-connect-link",
  "support-request", "terminal-connection-token", "terminal-payment-intent",
];

function functionSlugs(): string[] {
  return readdirSync(functionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== "_shared")
    .map((entry) => entry.name)
    .sort();
}

function verifyJwt(slug: string): string | null {
  const match = config.match(new RegExp(`\\[functions\\.${slug}\\]\\s+verify_jwt = (true|false)`));
  return match?.[1] ?? null;
}

test("every edge function has an explicit verify_jwt entry matching production", () => {
  const slugs = functionSlugs();
  assert.deepEqual(slugs, [...PUBLIC_JWT_OFF, ...SIGNED_IN_JWT_ON].sort());
  for (const slug of PUBLIC_JWT_OFF) assert.equal(verifyJwt(slug), "false", slug);
  for (const slug of SIGNED_IN_JWT_ON) assert.equal(verifyJwt(slug), "true", slug);
});

test("public endpoints use request_limits, except signed webhooks and secret-gated cron", () => {
  const skip = new Set(["stripe-webhook", "billing-webhook", "send-reminders", "account-lifecycle"]);
  for (const slug of PUBLIC_JWT_OFF) {
    const src = readFileSync(new URL(`../supabase/functions/${slug}/index.ts`, import.meta.url), "utf8");
    if (skip.has(slug)) {
      if (slug.includes("webhook")) assert.match(src, /constructEvent|constructEventAsync|webhook/);
      else assert.match(src, /x-cron-secret|CRON_SECRET/);
      continue;
    }
    assert.match(src, /rateLimit\(/, `${slug} is missing rateLimit`);
  }
});

test("technician job scope is enforced in the 0089 migration", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0089_technician_job_scope.sql", import.meta.url), "utf8");
  assert.match(sql, /create or replace function public\.can_see_job/);
  assert.match(sql, /my_role\(\) is distinct from 'Technician'/);
  assert.match(sql, /can_see_job\(assigned_to\)/);
  assert.match(sql, /can_see_job_id\(job_id\)/);
  assert.match(sql, /can_see_checklist_item/);
  assert.match(sql, /ensure_job_checklist/);
  assert.match(sql, /submit_job_checklist/);
  assert.match(sql, /set search_path = public/);
  assert.match(sql, /drop policy if exists "read jobs"/);
  assert.match(sql, /create or replace function public\.safe_uuid/);
  assert.match(sql, /can_see_checklist_item\(public\.safe_uuid\(\(storage\.foldername\(name\)\)\[2\]\)\)/);
  assert.doesNotMatch(sql, /foldername\(name\)\)\[2\]\)::uuid/);
  assert.match(sql, /team_members_sync_job_assignment/);
  assert.match(sql, /set assigned_to = new\.name/);
  assert.match(sql, /prune_request_limits/);
  assert.match(sql, /interval '24 hours'/);
});

test("calendar-feed rate-limits by feed token hash, and request_limits rows are pruned", () => {
  const feed = readFileSync(new URL("../supabase/functions/calendar-feed/index.ts", import.meta.url), "utf8");
  const limit = readFileSync(new URL("../supabase/functions/_shared/limit.ts", import.meta.url), "utf8");
  assert.match(feed, /sha256Hex\(t\)/);
  assert.match(feed, /clientIp\(req\)/);
  assert.doesNotMatch(feed, /rateLimit\("calendar-feed", clientIp\(req\)/);
  assert.match(limit, /prune_request_limits/);
  assert.match(limit, /24 \* 60 \* 60 \* 1000/);
});

test("token HTML pages set a no-referrer meta tag", () => {
  for (const file of ["../index.html", "../public/quote.html", "../public/portal.html", "../public/book.html", "../public/manage.html", "../public/lead.html"]) {
    const html = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(html, /<meta name="referrer" content="no-referrer"/);
  }
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.match(headers, /Referrer-Policy: no-referrer/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /X-Frame-Options: DENY/);
});

test("the estimate re-suggest prompt uses the in-app confirm dialog", () => {
  const src = readFileSync(new URL("../src/components/EstimateForm.tsx", import.meta.url), "utf8");
  assert.match(src, /useConfirm/);
  assert.doesNotMatch(src, /[^.\w]confirm\(/);
});
