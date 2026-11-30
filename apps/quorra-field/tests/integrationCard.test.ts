import assert from "node:assert/strict";
import { test } from "node:test";
import { integrationCardClass, quoConnectedFromRpc } from "../src/lib/integrationCard.ts";

test("Quo is a live card, and connecting it does not use the coming-soon style", () => {
  assert.equal(integrationCardClass(true, false), "int-card");
  assert.equal(integrationCardClass(true, true), "int-card on");
  assert.equal(integrationCardClass(true, true).includes("soon"), false);
  assert.equal(integrationCardClass(false, false), "int-card soon");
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
