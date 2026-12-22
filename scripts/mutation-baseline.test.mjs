import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "mutation-baseline.mjs");

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "mutation-baseline-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

function runCheck(dir) {
  const summary = join(dir, "summary.md");
  const run = spawnSync(
    process.execPath,
    [SCRIPT, "check", "--missed", join(dir, "missed.txt"), "--baseline", join(dir, "baseline.txt")],
    { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary } },
  );
  let written = "";
  try { written = readFileSync(summary, "utf8"); } catch { /* no summary written */ }
  return { ...run, written };
}

const BASELINE = "replace < with <= in create_escrow  # equivalent mutant\n";
const MISSED = "src/create.rs:10:5: replace < with <= in create_escrow\n";

test("summary table carries total, caught, missed, timeout and unviable counts", () => {
  const dir = fixture({
    "baseline.txt": BASELINE,
    "missed.txt": MISSED,
    "caught.txt": "src/a.rs:1:1: replace a\nsrc/b.rs:2:2: replace b\nsrc/c.rs:3:3: replace c\n",
    "timeout.txt": "src/d.rs:4:4: replace d\n",
    "unviable.txt": "src/e.rs:5:5: replace e\nsrc/f.rs:6:6: replace f\n",
  });
  try {
    const run = runCheck(dir);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.written, /\| Total \| 7 \|/);
    assert.match(run.written, /\| Caught \| 3 \|/);
    assert.match(run.written, /\| Missed \| 1 \|/);
    assert.match(run.written, /\| Timeout \| 1 \|/);
    assert.match(run.written, /\| Unviable \| 2 \|/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("new survivors are listed and fail the check", () => {
  const dir = fixture({
    "baseline.txt": BASELINE,
    "missed.txt": `${MISSED}src/release.rs:20:5: replace > with >= in release\n`,
    "caught.txt": "", "timeout.txt": "", "unviable.txt": "",
  });
  try {
    const run = runCheck(dir);
    assert.equal(run.status, 1);
    assert.match(run.written, /replace > with >= in release/);
    assert.match(run.written, /\| Missed \| 2 \|/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("missing sibling lists are reported as not reported, not zero", () => {
  const dir = fixture({ "baseline.txt": BASELINE, "missed.txt": MISSED });
  try {
    const run = runCheck(dir);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.written, /\| Caught \| not reported \|/);
    assert.match(run.written, /\| Total \| not reported \|/);
    assert.match(run.written, /\| Missed \| 1 \|/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a missing missed list still writes a summary and exits 2", () => {
  const dir = fixture({ "baseline.txt": BASELINE });
  try {
    const run = runCheck(dir);
    assert.equal(run.status, 2);
    assert.match(run.written, /Mutation testing/);
    assert.match(run.written, /did not finish|no mutant list/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
