import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { buildSoakSummary, contractIdFromDeployments } from "./soak-summary.mjs";

const CONTRACT = `C${"A".repeat(55)}`;

function report() {
  return {
    testResults: [
      {
        name: "/home/runner/work/repo/sdk/tests/testnet-integration.test.ts",
        status: "failed",
        assertionResults: [
          { status: "passed" },
          { status: "passed" },
          { status: "failed" },
          { status: "skipped" },
          { status: "todo" },
        ],
      },
      {
        name: "/home/runner/work/repo/sdk/tests/factory-integration.test.ts",
        status: "passed",
        assertionResults: [{ status: "passed" }, { status: "pending" }],
      },
      {
        name: "/home/runner/work/repo/sdk/tests/broken-integration.test.ts",
        status: "failed",
        assertionResults: [],
      },
    ],
  };
}

test("counts passed, failed and skipped per test file with a total row", () => {
  const md = buildSoakSummary({
    report: report(),
    failureKind: "SDK_TEST_FAILURE: integration assertion or SDK call failed",
    contractId: CONTRACT,
  });
  assert.match(md, /\| tests\/testnet-integration\.test\.ts \| 2 \| 1 \| 2 \|/);
  assert.match(md, /\| tests\/factory-integration\.test\.ts \| 1 \| 0 \| 1 \|/);
  // A file that failed to load has no assertions; it still counts as failed.
  assert.match(md, /\| tests\/broken-integration\.test\.ts \| 0 \| 1 \| 0 \|/);
  assert.match(md, /\| \*\*Total\*\* \| \*\*3\*\* \| \*\*2\*\* \| \*\*3\*\* \|/);
  assert.match(md, /SDK_TEST_FAILURE/);
  assert.ok(md.includes(CONTRACT));
});

test("a passing run says so and needs no classification", () => {
  const md = buildSoakSummary({
    report: { testResults: [{ name: "tests/a-integration.test.ts", status: "passed", assertionResults: [{ status: "passed" }] }] },
    failureKind: "",
    contractId: CONTRACT,
  });
  assert.match(md, /passed/i);
  assert.doesNotMatch(md, /Failure classification/);
});

test("missing results still produce a summary with classification and contract", () => {
  const md = buildSoakSummary({
    report: null,
    failureKind: "INFRASTRUCTURE_FAILURE: Friendbot, RPC, or testnet unavailable",
    contractId: CONTRACT,
  });
  assert.match(md, /No test results/);
  assert.match(md, /INFRASTRUCTURE_FAILURE/);
  assert.ok(md.includes(CONTRACT));
});

test("an invalid contract id is not echoed into the summary", () => {
  const md = buildSoakSummary({ report: null, failureKind: "", contractId: "not-a-contract|secret" });
  assert.doesNotMatch(md, /not-a-contract/);
  assert.match(md, /unknown/);
});

test("contract id comes from the newest verified testnet deployment", () => {
  const doc = {
    deployments: [
      { network: "testnet", contractId: `C${"B".repeat(55)}`, verification: [{ result: "Passed" }] },
      { network: "testnet", contractId: CONTRACT, verification: [{ result: "Passed" }] },
      { network: "testnet", contractId: `C${"D".repeat(55)}`, verification: [{ result: "Failed" }] },
    ],
  };
  assert.equal(contractIdFromDeployments(doc), CONTRACT);
  assert.equal(contractIdFromDeployments({ deployments: [] }), null);
  assert.equal(contractIdFromDeployments(null), null);
});

test("CLI appends to GITHUB_STEP_SUMMARY and exits 0 without a report file", () => {
  const dir = mkdtempSync(join(tmpdir(), "soak-summary-"));
  try {
    const summary = join(dir, "summary.md");
    const script = join(dirname(fileURLToPath(import.meta.url)), "soak-summary.mjs");
    const run = spawnSync(process.execPath, [script, join(dir, "missing.json")], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: summary,
        FAILURE_KIND: "TESTNET_RESET: deployed escrow contract or WASM missing",
        TESTNET_CONTRACT_ID: CONTRACT,
      },
    });
    assert.equal(run.status, 0, run.stderr);
    const written = readFileSync(summary, "utf8");
    assert.match(written, /TESTNET_RESET/);
    assert.ok(written.includes(CONTRACT));
    assert.match(run.stdout, /Nightly testnet soak/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
