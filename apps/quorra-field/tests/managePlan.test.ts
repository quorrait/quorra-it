import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MANAGE_PLAN_MESSAGE,
  contactLimitKey,
  customerMatchesContact,
  managePlanAgainSentence,
  managePlanPageUrl,
  parseContact,
  phoneDigits,
  planLinkMessage,
} from "../supabase/functions/_shared/managePlan.ts";

test("phone numbers normalize to 10 digits", () => {
  assert.equal(phoneDigits("(916) 555-0142"), "9165550142");
  assert.equal(phoneDigits("916-555-0142"), "9165550142");
  assert.equal(phoneDigits("1 (916) 555-0142"), "9165550142");
  assert.equal(phoneDigits("+1 916.555.0142"), "9165550142");
  assert.equal(phoneDigits("9165550142 ext 12"), "9165550142");
  assert.equal(phoneDigits("9165550142x12"), "9165550142");
  assert.equal(phoneDigits("555-0142"), "");
  assert.equal(phoneDigits("+44 20 7946 0958"), "");
});

test("a name or a street address is not a contact", () => {
  assert.deepEqual(parseContact("Jane Smith"), { email: "", phone: "" });
  assert.deepEqual(parseContact("123 Main St, Sacramento CA 95814"), { email: "", phone: "" });
  assert.deepEqual(parseContact("  Maria@Example.com "), { email: "maria@example.com", phone: "" });
  assert.deepEqual(parseContact("maria_delgado@example.com"), { email: "maria_delgado@example.com", phone: "" });
  assert.deepEqual(parseContact("9165550142 at 123 Main St"), { email: "", phone: "" });
  assert.deepEqual(parseContact("(916) 555-0142"), { email: "", phone: "9165550142" });
  assert.equal(customerMatchesContact({ email: "maria@example.com", phone: "(916) 555-0142", name: "Jane Smith" } as { email: string; phone: string }, parseContact("Jane Smith")), false);
  assert.equal(customerMatchesContact({ email: "other@example.com", phone: "916-555-0142" }, parseContact("maria@example.com")), false);
  assert.equal(customerMatchesContact({ email: " maria@example.com ", phone: "" }, parseContact("Maria@Example.com")), true);
  assert.equal(customerMatchesContact({ email: "", phone: "+1 (916) 555-0142" }, parseContact("916.555.0142")), true);
});

test("the lookup answer does not say whether someone matched", () => {
  assert.equal(MANAGE_PLAN_MESSAGE, "If we found a match, we sent a link to manage your plan. Check your email or texts.");
  assert.equal(/not found|no match|no customer/i.test(MANAGE_PLAN_MESSAGE), false);
});

test("rate-limit keys use the normalized contact", () => {
  assert.equal(contactLimitKey(parseContact("Maria@Example.com")), "e:maria@example.com");
  assert.equal(contactLimitKey(parseContact("(916) 555-0142")), "p:9165550142");
  assert.equal(contactLimitKey(parseContact("Jane Smith")), "");
});

test("the public page url is the contractor key and nothing else", () => {
  const key = "a".repeat(32);
  assert.equal(managePlanPageUrl("https://quorradispatch.com/app/", key), `https://quorradispatch.com/app/manage.html?k=${key}`);
  assert.equal(managePlanPageUrl("https://quorradispatch.com/app", "short"), "");
  assert.equal(managePlanPageUrl("https://quorradispatch.com/app", ""), "");
});

test("the portal link message names the business and not the price", () => {
  const text = planLinkMessage({
    first: "Maria Delgado",
    business: "Summit Home Services",
    portal: "https://quorradispatch.com/app/portal.html?t=abc123abc123abcd",
  });
  assert.match(text, /^Hi Maria, Summit Home Services sent a private link/);
  assert.match(text, /portal\.html\?t=abc123abc123abcd/);
  assert.equal(text.includes("$"), false);
  assert.ok(text.length < 1600);
  const again = managePlanAgainSentence("https://quorradispatch.com/app/manage.html?k=abc");
  assert.match(again, /Manage my plan/);
  assert.match(again, /email or mobile number/);
  assert.equal(managePlanAgainSentence(""), "");
});
