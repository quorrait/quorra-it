import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("sidebar Settings sits above the account footer instead of floating mid-column", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const foot = css.match(/\.side-foot\s*\{[^}]+\}/);
  const bottom = css.match(/\.side-bottom\s*\{[^}]+\}/);
  assert.ok(foot, ".side-foot rule should exist");
  assert.ok(bottom, ".side-bottom rule should exist");
  assert.match(foot[0], /margin-top:\s*0/);
  assert.doesNotMatch(foot[0], /margin-top:\s*auto/);
  assert.match(bottom[0], /margin-top:\s*auto/);
});
