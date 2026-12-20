import assert from "node:assert/strict";
import { test } from "node:test";
import { recoveryUrlPresent } from "../src/lib/recovery.ts";
import { changePasswordError } from "../src/lib/changePassword.ts";

test("recovery links are recognized from the hash or the query", () => {
  assert.equal(recoveryUrlPresent("https://quorradispatch.com/app/#access_token=tok&refresh_token=ref&type=recovery"), true);
  assert.equal(recoveryUrlPresent("https://quorradispatch.com/app/?code=pkce-code&type=recovery"), true);
  assert.equal(recoveryUrlPresent("https://quorradispatch.com/app/#/settings"), false);
  assert.equal(recoveryUrlPresent("https://quorradispatch.com/app/#/"), false);
  assert.equal(recoveryUrlPresent("https://quorradispatch.com/app/?type=signup&code=abc"), false);
  assert.equal(recoveryUrlPresent("capacitor://localhost/#/"), false);
});

test("settings password change checks current, length, match, and reuse", () => {
  assert.equal(changePasswordError("", "abcdefgh", "abcdefgh"), "Enter your current password.");
  assert.equal(changePasswordError("old-pass", "short", "short"), "Password must be at least 8 characters.");
  assert.equal(changePasswordError("old-pass", "abcdefgh", "abcdefgX"), "The passwords do not match.");
  assert.equal(changePasswordError("abcdefgh", "abcdefgh", "abcdefgh"), "Choose a password that is different from the current one.");
  assert.equal(changePasswordError("old-pass", "new-pass", "new-pass"), null);
});
