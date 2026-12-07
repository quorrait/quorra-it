import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { integrationCardClass, integrationGated, quoConnectedFromRpc, quoTextingOn } from "../src/lib/integrationCard.ts";

const integrationsPage = readFileSync(new URL("../src/pages/Integrations.tsx", import.meta.url), "utf8");

test("Quo is a live card, and connecting it does not use the coming-soon style", () => {
  assert.equal(integrationCardClass(true, false), "int-card");
  assert.equal(integrationCardClass(true, true), "int-card on");
  assert.equal(integrationCardClass(true, true).includes("soon"), false);
  assert.equal(integrationCardClass(false, false), "int-card soon");
});

test("Quo texting stays off unless integrations is allowed, even when a number is saved", () => {
  assert.equal(quoTextingOn({ allowed: false, connected: true, phone: "+19165550100" }), false);
  assert.equal(quoTextingOn({ allowed: true, connected: true, phone: "+19165550100" }), true);
  assert.equal(quoTextingOn({ allowed: true, connected: true, phone: "" }), false);
  assert.equal(integrationGated("quo"), true);
  assert.equal(integrationGated("adp"), true);
  assert.equal(integrationGated("zapier"), true);
  assert.equal(integrationGated("stripe"), false);
  assert.equal(integrationGated("cal"), false);
  assert.equal(integrationGated("qbo"), false);
});

test("ADP is one coming-soon card and its logo is the bundled mark", () => {
  const cards = integrationsPage.match(/id: "adp"/g) ?? [];
  assert.equal(cards.length, 1);
  assert.match(integrationsPage, /id: "adp"[\s\S]*?live: false/);
  assert.doesNotMatch(integrationsPage, /open\?\.id === "adp"/);
  assert.match(integrationsPage, /adp-icon\.svg/);
  const svg = readFileSync(new URL("../src/assets/adp-icon.svg", import.meta.url), "utf8");
  assert.match(svg, /fill="#D0271D"/);
  assert.match(svg, /<path /);
});

test("quo_public_status is read back as the connected number", () => {
  assert.deepEqual(quoConnectedFromRpc([{ phone_number: "+19165550100", phone_number_id: "PNabc", connected_at: "2026-11-30T00:00:00Z" }]), {
    quo_connected: true,
    quo_phone_number: "+19165550100",
  });
  assert.deepEqual(quoConnectedFromRpc({ phoneNumber: "+19165550100" }), {
    quo_connected: true,
    quo_phone_number: "+19165550100",
  });
  assert.deepEqual(quoConnectedFromRpc([]), { quo_connected: false, quo_phone_number: "" });
  assert.deepEqual(quoConnectedFromRpc(null), { quo_connected: false, quo_phone_number: "" });
});
