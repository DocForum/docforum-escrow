// The SDK release workflow and the docs must agree on the tag prefix:
// CONTRIBUTING.md, README.md and scripts/compatibility-matrix.mjs all use
// `sdk-v<version>` tags. A mismatched workflow trigger silently skips the
// release on every tag push, so assert both halves here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const WORKFLOW = new URL("../.github/workflows/release-sdk.yml", import.meta.url);

function workflowSource() {
  return readFileSync(WORKFLOW, "utf8");
}

test("release-sdk.yml triggers on sdk-v* tags", () => {
  const source = workflowSource();
  const trigger = /tags:\n\s+- "([^"]+)"/.exec(source);
  assert.ok(trigger, "release-sdk.yml must declare a tag trigger");
  assert.equal(trigger[1], "sdk-v*");
});

test("release-sdk.yml compares the tag against the sdk-v prefix", () => {
  const source = workflowSource();
  const expected = /EXPECTED="([^"]*)"/.exec(source);
  assert.ok(expected, "release-sdk.yml must build the expected tag name");
  assert.equal(expected[1], "sdk-v${PKG_VERSION}");
});
