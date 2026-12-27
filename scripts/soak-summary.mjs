#!/usr/bin/env node
/**
 * Nightly testnet soak: write the job summary (issue #585).
 *
 * The soak workflow runs the SDK live suite with vitest's JSON reporter and
 * then calls this script with `if: always()`, so the summary lands on a
 * green run and on a failed one. It reads the per-file results from the
 * JSON report, the failure classification the workflow worked out, and the
 * contract id the suite ran against, and writes a short markdown table to
 * stdout and to `$GITHUB_STEP_SUMMARY` when that is set.
 *
 * Usage (from the repository root):
 *   node scripts/soak-summary.mjs [results.json]
 *
 * Environment:
 *   FAILURE_KIND          classification from the integration step, if any
 *   SIMULATED             "true" for the forced failure-reporting check
 *   TESTNET_CONTRACT_ID   overrides the contract id from deployments.json
 *
 * A missing or unreadable results file is an expected failure mode (setup
 * died before vitest wrote anything), so it still produces a summary and
 * exits 0. The job result itself is decided by the integration step.
 *
 * Only public values go in the summary: test file names, counts, the
 * classification line and the public contract id. No secrets, no account
 * keys.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_ID = /^C[A-Z2-7]{55}$/;
// vitest reports skipped, pending, todo and disabled for tests that did not
// run. The summary calls all of them skipped.
const SKIPPED = new Set(["skipped", "pending", "todo", "disabled"]);

/** Newest verified testnet contract id, mirroring sdk knownContractId(). */
export function contractIdFromDeployments(doc) {
  const deployments = Array.isArray(doc?.deployments) ? doc.deployments : [];
  for (let i = deployments.length - 1; i >= 0; i -= 1) {
    const record = deployments[i];
    const verified =
      Array.isArray(record?.verification) &&
      record.verification.length > 0 &&
      record.verification.every((entry) => entry?.result === "Passed");
    if (record?.network === "testnet" && verified && CONTRACT_ID.test(record.contractId ?? "")) {
      return record.contractId;
    }
  }
  return null;
}

function fileLabel(name) {
  const text = String(name ?? "unknown test file");
  const sdkAt = text.lastIndexOf("/sdk/");
  const label = sdkAt === -1 ? text.split("/").pop() : text.slice(sdkAt + "/sdk/".length);
  return label.replace(/\|/g, "\\|");
}

function countFile(result) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  const assertions = Array.isArray(result?.assertionResults) ? result.assertionResults : [];
  for (const assertion of assertions) {
    if (assertion?.status === "passed") counts.passed += 1;
    else if (assertion?.status === "failed") counts.failed += 1;
    else if (SKIPPED.has(assertion?.status)) counts.skipped += 1;
  }
  // A file that failed to load or crashed has no failed assertion to count.
  // Count the file itself so the total never reads green on a broken run.
  if (result?.status === "failed" && counts.failed === 0) counts.failed = 1;
  return counts;
}

function cleanLine(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function buildSoakSummary({ report, failureKind, contractId, simulated = false }) {
  const lines = ["## Nightly testnet soak", ""];
  const id = CONTRACT_ID.test(contractId ?? "") ? contractId : "unknown";
  lines.push(`- Contract tested: \`${id}\``);

  const kind = simulated
    ? "SOAK_FORCED_FAILURE: manual issue-reporting check"
    : cleanLine(failureKind);
  if (kind) lines.push(`- Failure classification: ${kind}`);
  lines.push("");

  const results = Array.isArray(report?.testResults) ? report.testResults : null;
  if (!results || results.length === 0) {
    lines.push(
      "No test results file was produced, so there are no per-file counts for this run. " +
        "The suite failed before vitest wrote its report, or the run was stopped early.",
      "",
    );
    return lines.join("\n");
  }

  const totals = { passed: 0, failed: 0, skipped: 0 };
  lines.push("| Test file | Passed | Failed | Skipped |", "| --- | ---: | ---: | ---: |");
  for (const result of results) {
    const counts = countFile(result);
    totals.passed += counts.passed;
    totals.failed += counts.failed;
    totals.skipped += counts.skipped;
    lines.push(
      `| ${fileLabel(result?.name)} | ${counts.passed} | ${counts.failed} | ${counts.skipped} |`,
    );
  }
  lines.push(
    `| **Total** | **${totals.passed}** | **${totals.failed}** | **${totals.skipped}** |`,
    "",
  );
  if (!kind && totals.failed === 0) lines.push("The live suite passed.", "");
  return lines.join("\n");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function main(argv) {
  const resultsPath = resolve(
    argv[0] ?? join(REPO_ROOT, "sdk", "testnet-soak-results.json"),
  );
  const report = existsSync(resultsPath) ? readJson(resultsPath) : null;
  const contractId =
    process.env.TESTNET_CONTRACT_ID ??
    contractIdFromDeployments(readJson(join(REPO_ROOT, "deployments.json")));
  const markdown = buildSoakSummary({
    report,
    failureKind: process.env.FAILURE_KIND,
    contractId,
    simulated: process.env.SIMULATED === "true",
  });
  process.stdout.write(`${markdown}\n`);
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (target) appendFileSync(target, `${markdown}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
