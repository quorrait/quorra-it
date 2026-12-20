import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrivedAwaitingConfirm,
  confirmQueryPresent,
  isUnconfirmedEmailMessage,
  shouldShowConfirmResend,
} from "../src/lib/confirmEmail.ts";

test("unconfirmed-email errors are recognized from the sign-in message", () => {
  assert.equal(isUnconfirmedEmailMessage("Email not confirmed"), true);
  assert.equal(isUnconfirmedEmailMessage("Check your email to confirm your account"), true);
  assert.equal(isUnconfirmedEmailMessage("Email or password is incorrect."), false);
});

test("post-purchase signup is detected from the query flag on path or hash routes", () => {
  assert.equal(confirmQueryPresent("?confirm=1", ""), true);
  assert.equal(confirmQueryPresent("", "#/?confirm=1"), true);
  assert.equal(confirmQueryPresent("", "#/join?code=abc"), false);
  assert.equal(confirmQueryPresent("?demo=1", ""), false);
});

test("login treats a stored signup email as awaiting confirmation", () => {
  assert.equal(arrivedAwaitingConfirm("", "", "owner@shop.com"), true);
  assert.equal(arrivedAwaitingConfirm("?confirm=1", "", ""), true);
  assert.equal(arrivedAwaitingConfirm("", "", ""), false);
});

test("the resend button stays hidden on a normal sign-in", () => {
  assert.equal(shouldShowConfirmResend({ demo: false, mode: "in", awaitingConfirm: false }), false);
  assert.equal(shouldShowConfirmResend({ demo: true, mode: "in", awaitingConfirm: true }), false);
  assert.equal(shouldShowConfirmResend({ demo: false, mode: "forgot", awaitingConfirm: true }), false);
  assert.equal(shouldShowConfirmResend({ demo: false, mode: "up", awaitingConfirm: true }), false);
  assert.equal(shouldShowConfirmResend({ demo: false, mode: "in", awaitingConfirm: true }), true);
});
