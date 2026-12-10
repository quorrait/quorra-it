import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { publicBrand, publicEmail, publicLogo, publicPhone } from "../supabase/functions/_shared/brandAccent.ts";
import {
  MANAGE_PLAN_MESSAGE,
  RESERVED_PORTAL_SLUGS,
  contactLimitKey,
  customerManageUrl,
  customerMatchesContact,
  friendlyManageUrl,
  managePlanAgainSentence,
  managePlanPageUrl,
  parseContact,
  phoneDigits,
  planLinkMessage,
  portalSlugError,
  safeCustomerManageUrl,
  suggestPortalSlug,
  validPortalSlug,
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

test("a short link is a lowercase slug, and the key link still works without one", () => {
  const key = "b".repeat(32);
  assert.equal(validPortalSlug("Sierra-Valley"), "sierra-valley");
  assert.equal(validPortalSlug("sierra--valley"), "");
  assert.equal(validPortalSlug("-sierra"), "");
  assert.equal(validPortalSlug("ab"), "");
  assert.equal(validPortalSlug("a".repeat(41)), "");
  assert.equal(validPortalSlug("admin"), "");
  assert.equal(portalSlugError("Admin"), "That name is reserved. Try another.");
  assert.equal(portalSlugError("sierra valley"), "Use lowercase letters, numbers, and hyphens. It cannot start or end with a hyphen.");
  assert.equal(portalSlugError("sierra-valley"), "");
  assert.equal(suggestPortalSlug("Sierra Valley Heating, LLC"), "sierra-valley-heating");
  assert.equal(suggestPortalSlug("Quorra Dispatch"), "");
  assert.equal(suggestPortalSlug("A"), "");
  assert.equal(friendlyManageUrl("https://quorradispatch.com", "sierra-valley"), "https://quorradispatch.com/p/sierra-valley");
  assert.equal(friendlyManageUrl("http://quorradispatch.com", "sierra-valley"), "");
  assert.equal(
    customerManageUrl("https://quorradispatch.com", "https://quorradispatch.com/app", { lead_key: key, portal_slug: "sierra-valley" }),
    "https://quorradispatch.com/p/sierra-valley",
  );
  assert.equal(
    customerManageUrl("https://quorradispatch.com", "https://quorradispatch.com/app/", { lead_key: key, portal_slug: "" }),
    `https://quorradispatch.com/app/manage.html?k=${key}`,
  );
  assert.equal(safeCustomerManageUrl("https://quorradispatch.com/p/sierra-valley"), "https://quorradispatch.com/p/sierra-valley");
  assert.equal(safeCustomerManageUrl("https://www.quorradispatch.com/p/sierra-valley?x=1"), "");
  assert.equal(safeCustomerManageUrl("https://evil.example/p/sierra-valley"), "");
  assert.equal(safeCustomerManageUrl("https://quorradispatch.com/p/admin"), "");
  assert.equal(safeCustomerManageUrl(`https://quorradispatch.com/app/manage.html?k=${key}&next=https://evil.example`), `https://quorradispatch.com/app/manage.html?k=${key}`);
});

test("the reserved slug list matches the page and the migration", () => {
  const joined = RESERVED_PORTAL_SLUGS.join(" ");
  const brand = readFileSync(new URL("../public/brand.js", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../supabase/migrations/0072_portal_slug.sql", import.meta.url), "utf8");
  assert.match(brand, new RegExp(joined.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  for (const word of RESERVED_PORTAL_SLUGS) assert.match(sql, new RegExp(`'${word}'`));
  assert.match(sql, /portal_slug/);
  assert.match(sql, /business_portal_slug_uidx/);
});

test("a public brand is the name, logo, and accent only", () => {
  const brand = publicBrand({
    name: "  Sierra   Valley ",
    logo: "javascript:alert(1)",
    doc_settings: { accent: "#1d4e89", note: "private" },
    email_templates: { _style: { accent: "#ffffff" }, invoice: "secret wording" },
  });
  assert.deepEqual(brand, { name: "Sierra Valley", logo: null, accent: "#1D4E89" });
  assert.equal(publicLogo("https://cdn.example.com/logo.png"), "https://cdn.example.com/logo.png");
  assert.equal(publicLogo("http://cdn.example.com/logo.png"), null);
  assert.equal(publicLogo("data:image/svg+xml,<svg></svg>"), null);
  const png = "data:image/png;base64,aaaa";
  assert.equal(publicLogo(png), png);
  assert.equal(publicPhone("(916) 555-0142"), "(916) 555-0142");
  assert.equal(publicPhone("not a phone"), "");
  assert.equal(publicEmail("office@example.com"), "office@example.com");
  assert.equal(publicEmail("office"), "");
  assert.equal("phone" in brand, false);
  assert.equal("email" in brand, false);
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
