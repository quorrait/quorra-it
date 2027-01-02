import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolveAlertTargets, resolveFallbackAlertTargets, resolveSelectedAlertTargets, selectedAlertMembers } from "../supabase/functions/_shared/alertRecipients.ts";
import { buildBookingSignalPayload, isBlockedResolvedIp, isPublicHttpsWebhook, webhookUrlError } from "../supabase/functions/_shared/bookingSignalFormat.ts";
import { parseBookingDelivery, quoDeliveryError, resolveBookingDelivery } from "../supabase/functions/_shared/bookingDelivery.ts";
import { approveBlock, canReviewRole, declineBlock, deliveryPrecheck, resolveActorRole } from "../supabase/functions/_shared/bookingReviewGuards.ts";
import { bookingAlertSaveError, buildOnlineBookingSave } from "../src/lib/bookingEditor.ts";
import { canReviewBookings, claimLabel, stripBookingOpsJob, stripBookingOpsLead } from "../src/lib/bookingOps.ts";

const hours = {
  days: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, start: "08:00", end: "17:00" })),
  job_minutes: 120,
  buffer_minutes: 30,
  notice_hours: 24,
  max_days: 30,
  tz: "America/Los_Angeles",
};

const team = [
  { id: "owner-row", name: "Alex", email: "alex@shop.example", active: true, account_owner: true },
  { id: "office-row", name: "Jenny", email: "jenny@shop.example", active: true, account_owner: false },
  { id: "tech-row", name: "Jake", email: "jake@shop.example", active: true, account_owner: false },
  { id: "gone-row", name: "Old", email: "old@shop.example", active: false, account_owner: false },
  { id: "dup-row", name: "Copy", email: "Jenny@shop.example", active: true, account_owner: false },
];
const members = [
  { user_id: "user-office", team_member_id: "office-row" },
  { user_id: "user-tech", team_member_id: "tech-row" },
  { user_id: "user-dup", team_member_id: "dup-row" },
];

test("selected alert members resolve owner and teammates, then dedupe emails and devices", () => {
  const selected = selectedAlertMembers(["owner-row", "office-row", "dup-row", "gone-row", "missing"], team);
  assert.deepEqual(selected.map((m) => m.id), ["owner-row", "office-row", "dup-row"]);
  const resolved = resolveSelectedAlertTargets({ ownerId: "owner-user", members: selected, accountMembers: members });
  assert.deepEqual(resolved.emails, ["alex@shop.example", "jenny@shop.example"]);
  assert.deepEqual(resolved.userIds, ["owner-user", "user-office", "user-dup"]);
});

test("empty or unset alert_member_ids falls back to the notify email and every login", () => {
  const fallback = resolveAlertTargets({
    ownerId: "owner-user",
    alertMemberIds: [],
    team,
    accountMembers: members,
    business: { notify_email: "office@shop.example", email: "hello@shop.example" },
  });
  assert.equal(fallback.selected, false);
  assert.deepEqual(fallback.emails, ["office@shop.example"]);
  assert.deepEqual(fallback.userIds, ["owner-user", "user-office", "user-tech", "user-dup"]);
  const unset = resolveAlertTargets({
    ownerId: "owner-user",
    alertMemberIds: undefined,
    team,
    accountMembers: members,
    business: { email: "hello@shop.example" },
  });
  assert.equal(unset.selected, false);
  assert.deepEqual(unset.emails, ["hello@shop.example"]);
  const inactiveOnly = resolveAlertTargets({
    ownerId: "owner-user",
    alertMemberIds: ["gone-row"],
    team,
    accountMembers: members,
    business: { notify_email: "office@shop.example" },
  });
  assert.equal(inactiveOnly.selected, false);
  assert.deepEqual(resolveFallbackAlertTargets({ ownerId: "owner-user", business: { notify_email: "office@shop.example" }, accountMembers: members }).emails, ["office@shop.example"]);
  const noEmailTeam = [
    { id: "office-row", name: "Jenny", email: "", active: true, account_owner: false },
  ];
  const emailFallback = resolveAlertTargets({
    ownerId: "owner-user",
    alertMemberIds: ["office-row"],
    team: noEmailTeam,
    accountMembers: members,
    business: { notify_email: "office@shop.example", email: "hello@shop.example" },
  });
  assert.equal(emailFallback.selected, true);
  assert.deepEqual(emailFallback.emails, ["office@shop.example"]);
  assert.deepEqual(emailFallback.userIds, ["user-office"]);
});

test("webhook URLs must be public HTTPS and reject loopback, private, and link-local hosts", () => {
  assert.equal(webhookUrlError(""), null);
  assert.equal(isPublicHttpsWebhook("https://hooks.example.com/quorra"), true);
  assert.equal(webhookUrlError("http://hooks.example.com/quorra"), "Webhook URL must start with https://.");
  for (const bad of [
    "https://localhost/hook",
    "https://127.0.0.1/hook",
    "https://10.0.0.8/hook",
    "https://192.168.1.20/hook",
    "https://172.16.0.4/hook",
    "https://172.31.255.1/hook",
    "https://169.254.1.1/hook",
    "https://[::1]/hook",
    "https://[::1]/",
    "https://[fc00::1]/hook",
    "https://[fd12:3456:789a::1]/hook",
    "https://[fe80::1]/hook",
    "https://printer.local/hook",
    "https://hooks.example.com:8443/quorra",
    "https://[::ffff:127.0.0.1]/hook",
  ]) {
    assert.equal(isPublicHttpsWebhook(bad), false, bad);
    assert.ok(webhookUrlError(bad), bad);
  }
  assert.equal(isPublicHttpsWebhook("https://hooks.example.com:443/quorra"), true);
  assert.equal(isBlockedResolvedIp("127.0.0.1"), true);
  assert.equal(isBlockedResolvedIp("::1"), true);
  assert.equal(isBlockedResolvedIp("::ffff:10.0.0.8"), true);
  assert.equal(isBlockedResolvedIp("8.8.8.8"), false);
});

test("booking signal payloads keep the required keys for created, moved, and canceled", () => {
  const source = {
    job_id: "job-1",
    customer_name: "Priya Nair",
    customer_phone: "(916) 555-0109",
    customer_email: "priya.nair@example.com",
    address: "1550 Pleasant Grove Blvd, Roseville, CA",
    service: "Diagnostic / service call",
    start_at: "2026-06-02T17:00:00.000Z",
    arrival_window_end: "2026-06-02T19:00:00.000Z",
    status: "scheduled",
    tz: "America/Los_Angeles",
  };
  for (const event of ["booking.created", "booking.moved", "booking.canceled"] as const) {
    const payload = buildBookingSignalPayload(event, source, { event_id: "evt-1", occurred_at: "2026-06-01T18:00:00.000Z" });
    assert.deepEqual(Object.keys(payload), [
      "event", "event_id", "occurred_at", "job_id", "customer_name", "customer_phone", "customer_email",
      "address", "service", "date", "start_time", "arrival_window", "status",
    ]);
    assert.equal(payload.event, event);
    assert.equal(payload.event_id, "evt-1");
    assert.equal(payload.job_id, "job-1");
    assert.equal(payload.customer_name, "Priya Nair");
    assert.match(payload.arrival_window, /10:00/);
    assert.equal(payload.status, "scheduled");
  }
});

test("move and decline delivery accepts none, email, and quo, and none wins over notify_customer", () => {
  assert.equal(parseBookingDelivery("none"), "none");
  assert.equal(parseBookingDelivery("email"), "email");
  assert.equal(parseBookingDelivery("quo"), "quo");
  assert.equal(parseBookingDelivery("twilio"), null);
  assert.equal(resolveBookingDelivery({ delivery: "none", notify_customer: true }), "none");
  assert.equal(resolveBookingDelivery({ delivery: "email" }), "email");
  assert.equal(resolveBookingDelivery({ delivery: "quo" }), "quo");
  assert.equal(resolveBookingDelivery({ notify_customer: false }), "none");
  assert.equal(resolveBookingDelivery({ notify_customer: true }), "legacy");
  assert.equal(resolveBookingDelivery({}), "legacy");
  assert.equal(quoDeliveryError({ connected: true, allowed: true }), null);
  assert.match(quoDeliveryError({ connected: false, allowed: true }) ?? "", /not connected/i);
  assert.match(quoDeliveryError({ connected: true, allowed: false }) ?? "", /Enterprise/);
});

test("booking editor saves alert members, signal email, and webhook URL", () => {
  const next = buildOnlineBookingSave({ enabled: true, legacy_note: "keep" } as never, {
    enabled: true,
    job_type_ids: [],
    member_ids: [],
    hours,
    limitZips: false,
    zipText: "",
    out_of_area_message: "",
    screening_questions: [],
    next_working_day_only: false,
    arrival_window_minutes: 0,
    daily_limit: "",
    alert_member_ids: ["office-row", "office-row", "owner-row"],
    signal_email: "  alerts@shop.example  ",
    webhook_url: "  https://hooks.example.com/quorra  ",
  });
  assert.deepEqual(next.alert_member_ids, ["office-row", "owner-row"]);
  assert.equal(next.signal_email, "alerts@shop.example");
  assert.equal(next.webhook_url, "https://hooks.example.com/quorra");
  assert.equal((next as { legacy_note?: string }).legacy_note, "keep");
  assert.equal(bookingAlertSaveError({ signal_email: "nope", webhook_url: "" }), "Enter a valid signal email address.");
  assert.equal(bookingAlertSaveError({ signal_email: "", webhook_url: "http://example.com" }), "Webhook URL must start with https://.");
  assert.equal(bookingAlertSaveError({ signal_email: "alerts@shop.example", webhook_url: "https://hooks.example.com/quorra" }), null);
});

test("actorRole fails closed, and approve/decline refuse the wrong state", () => {
  assert.equal(resolveActorRole("owner-1", "owner-1", null, null), "Owner");
  assert.equal(resolveActorRole("user-2", "owner-1", null, null), null);
  assert.equal(resolveActorRole("user-2", "owner-1", { team_member_id: null }, "Office"), null);
  assert.equal(resolveActorRole("user-2", "owner-1", { team_member_id: "tm-1" }, null), null);
  assert.equal(resolveActorRole("user-2", "owner-1", { team_member_id: "tm-1" }, "Office"), "Office");
  assert.equal(canReviewRole(null), false);
  assert.equal(canReviewRole("Technician"), false);
  assert.equal(canReviewRole("Office"), true);
  assert.equal(approveBlock({ booking_review_status: "pending", status: "scheduled" }), null);
  assert.ok(approveBlock({ booking_review_status: "approved", status: "scheduled" }));
  assert.ok(approveBlock({ booking_review_status: "pending", status: "completed" }));
  assert.equal(declineBlock({ booking_review_status: "pending", status: "scheduled" }), null);
  assert.equal(declineBlock({ booking_review_status: "approved", status: "scheduled" }), null);
  assert.ok(declineBlock({ booking_review_status: "declined", status: "canceled" }));
  assert.ok(declineBlock({ booking_review_status: "pending", status: "completed" }));
  assert.ok(declineBlock({ booking_review_status: "pending", status: "in_progress" }));
});

test("delivery is rejected before a move or decline when email or Quo cannot send", () => {
  assert.equal(deliveryPrecheck({ delivery: "none" }), null);
  assert.equal(deliveryPrecheck({ delivery: "email", email: "priya@example.com" }), null);
  assert.match(deliveryPrecheck({ delivery: "email", email: "" }) ?? "", /no email/i);
  assert.match(deliveryPrecheck({ delivery: "email", email: "not-an-email" }) ?? "", /no email/i);
  assert.equal(deliveryPrecheck({ delivery: "quo", phone: "9165550100", quoAllowed: true, quoConnected: true }), null);
  assert.match(deliveryPrecheck({ delivery: "quo", phone: "9165550100", quoAllowed: false, quoConnected: true }) ?? "", /Enterprise/);
  assert.match(deliveryPrecheck({ delivery: "quo", phone: "9165550100", quoAllowed: true, quoConnected: false }) ?? "", /not connected/i);
  assert.match(deliveryPrecheck({ delivery: "quo", phone: "", quoAllowed: true, quoConnected: true }) ?? "", /no phone/i);
});

test("review roles, claim labels, and stale upserts stay guarded", () => {
  assert.equal(canReviewBookings("Owner"), true);
  assert.equal(canReviewBookings("Manager"), true);
  assert.equal(canReviewBookings("Office"), true);
  assert.equal(canReviewBookings("Technician"), false);
  assert.equal(claimLabel({ claimed_by_name: "Jenny Park", claimed_at: new Date(Date.now() - 5 * 60_000).toISOString() }), "Claimed by Jenny Park · 5 min ago");
  const job = stripBookingOpsJob({ id: "j1", title: "Visit", booking_review_status: "pending", claimed_by: "u1", claimed_by_name: "Jenny" });
  assert.equal("booking_review_status" in job, false);
  assert.equal("claimed_by" in job, false);
  const lead = stripBookingOpsLead({ id: "l1", name: "Priya", claimed_at: "now" });
  assert.equal("claimed_at" in lead, false);
});

test("booking ops wiring stays on the approved functions and settings", () => {
  const card = readFileSync(new URL("../src/components/OnlineBookingCard.tsx", import.meta.url), "utf8");
  assert.match(card, /Team alerts/);
  assert.match(card, /Booking signal/);
  assert.match(card, /Signal email/);
  assert.match(card, /Webhook URL/);
  assert.doesNotMatch(card, /Customer auto-messages/);
  const config = readFileSync(new URL("../supabase/config.toml", import.meta.url), "utf8");
  assert.match(config, /\[functions.booking-action\]\nverify_jwt = true/);
  assert.match(config, /\[functions.job-reschedule\]\nverify_jwt = true/);
  assert.match(config, /\[functions.send-reminders\]\nverify_jwt = false/);
  assert.match(config, /\[functions.book-create\]\nverify_jwt = false/);
  assert.match(config, /\[functions.lead-intake\]\nverify_jwt = false/);
  const action = readFileSync(new URL("../supabase/functions/booking-action/index.ts", import.meta.url), "utf8");
  assert.match(action, /route: "quo"/);
  assert.doesNotMatch(action, /route: "auto"/);
  assert.match(action, /\.eq\("owner_id", ownerId\)\.eq\("user_id", userId\)/);
  assert.match(action, /approveBlock/);
  assert.match(action, /declineBlock/);
  assert.match(action, /assertDeliveryReady/);
  const move = readFileSync(new URL("../supabase/functions/job-reschedule/index.ts", import.meta.url), "utf8");
  assert.match(move, /route: "quo"/);
  assert.match(move, /booking.moved/);
  assert.ok(move.indexOf("deliveryPrecheck({") < move.indexOf("await assignableTech"));
  const reminders = readFileSync(new URL("../supabase/functions/send-reminders/index.ts", import.meta.url), "utf8");
  assert.match(reminders, /skipCustomer/);
  assert.match(reminders, /review === "declined"/);
  assert.doesNotMatch(reminders, /review === "pending"/);
  const signal = readFileSync(new URL("../supabase/functions/_shared/bookingSignal.ts", import.meta.url), "utf8");
  assert.match(signal, /Deno\.resolveDns/);
  assert.match(signal, /redirect: "manual"/);
  assert.doesNotMatch(signal, /webhook rejected", webhookUrl/);
  const create = readFileSync(new URL("../supabase/functions/book-create/index.ts", import.meta.url), "utf8");
  assert.match(create, /waitUntil/);
  const sql = readFileSync(new URL("../supabase/migrations/0092_booking_ops.sql", import.meta.url), "utf8");
  assert.match(sql, /booking_review_status = 'pending'| 'pending'/);
  assert.match(sql, /claim_booking_or_lead/);
  assert.match(sql, /app\.allow_booking_ops/);
  assert.match(sql, /jobs_protect_booking_ops/);
  assert.match(sql, /That lead is not linked to this booking/);
  assert.ok(sql.indexOf("from public.jobs j where j.id = job_id and j.owner_id = owner for update") < sql.indexOf("from public.leads l where l.id = lead_id and l.owner_id = owner for update"));
  const ui = readFileSync(new URL("../src/components/BookingReviewPanel.tsx", import.meta.url), "utf8");
  assert.match(ui, /Copy text/);
  assert.match(ui, /Don't send/);
  assert.match(ui, /Text via Quo/);
  assert.doesNotMatch(ui, /\bconfirm\(|\balert\(|\bprompt\(/);
});
