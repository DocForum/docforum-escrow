import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderMarkdown, type RunReport } from "../src/report.js";

const FIXTURE_REPORT: RunReport = {
  startedAt: "2026-01-15T12:00:00.000Z",
  finishedAt: "2026-01-15T12:00:12.345Z",
  durationMs: 12_345,
  config: {
    contractId: "CEXAMPLECONTRACT0000000000000000000000000000000000000000",
    token: "CEXAMPLETOKEN0000000000000000000000000000000000000000000",
    rpcUrl: "http://127.0.0.1:8000/soroban/rpc",
    networkPassphrase: "Standalone Network ; February 2017",
    friendbotUrl: "http://127.0.0.1:8000/friendbot",
    escrows: 100,
    channels: 10,
    payees: 5,
    amount: "1000",
    refundShare: 0.1,
    maxFailures: 0,
    verifyConcurrency: 10,
    outDir: "/tmp/out",
  },
  phases: [
    {
      name: "create",
      attempted: 100,
      succeeded: 98,
      failed: 2,
      durationMs: 5_500,
      throughputPerSecond: 17.82,
      latency: {
        count: 98,
        minMs: 250,
        p50Ms: 410.5,
        p90Ms: 520.25,
        p99Ms: 610,
        maxMs: 640.75,
        meanMs: 420.1,
      },
    },
    {
      name: "settle",
      attempted: 98,
      succeeded: 97,
      failed: 1,
      durationMs: 4_250,
      throughputPerSecond: 22.82,
      latency: {
        count: 97,
        minMs: 200,
        p50Ms: 310,
        p90Ms: 420,
        p99Ms: 500,
        maxMs: 530,
        meanMs: 325,
      },
    },
  ],
  retries: { createPreflight: 4, settlePreflight: 1, createFootprint: 2 },
  failures: {
    total: 3,
    byClass: {
      sequence: 2,
      "rpc-throughput": 1,
    },
    examples: [
      { phase: "create", classification: "sequence", message: "tx_bad_seq" },
      { phase: "create", classification: "rpc-throughput", message: "HTTP 429 Too Many Requests" },
      { phase: "settle", classification: "sequence", message: "tx_bad_seq" },
    ],
  },
  verification: {
    checked: 98,
    mismatches: [{ escrowId: "42", expected: "Released", actual: "Funded" }],
    duplicateIds: [],
    passed: false,
  },
  passed: false,
};

describe("renderMarkdown", () => {
  it("matches the checked-in expected Markdown fixture", () => {
    const expected = readFileSync(
      new URL("./fixtures/expected-report.md", import.meta.url),
      "utf8",
    ).replace(/\r\n/g, "\n");
    assert.equal(renderMarkdown(FIXTURE_REPORT), expected);
  });

  it("renders em-dashes for null latency and omits failure tables when failures are 0", () => {
    const passing: RunReport = {
      ...FIXTURE_REPORT,
      phases: [
        {
          name: "create",
          attempted: 0,
          succeeded: 0,
          failed: 0,
          durationMs: 0,
          throughputPerSecond: 0,
          latency: null,
        },
      ],
      failures: { total: 0, byClass: {}, examples: [] },
      verification: { checked: 0, mismatches: [], duplicateIds: [], passed: true },
      passed: true,
    };

    const md = renderMarkdown(passing);
    assert.match(md, /\| create \| 0 \| 0 \| 0 \| 0 \| 0 \| — \| — \| — \| — \|/);
    assert.match(md, /Total: 0\n\n## Correctness verification/);
    assert.match(md, /- Verdict: PASS/);
    assert.match(md, /\*\*Overall: PASS\*\*/);
  });

  it("caps verification mismatch rows at 20 with a truncation note", () => {
    const mismatches = Array.from({ length: 23 }, (_, i) => ({
      escrowId: String(i + 1),
      expected: "Released",
      actual: "Funded",
    }));
    const report: RunReport = {
      ...FIXTURE_REPORT,
      verification: { checked: 23, mismatches, duplicateIds: [], passed: false },
    };

    const md = renderMarkdown(report);
    assert.match(md, /\| 20 \| Released \| Funded \|/);
    assert.doesNotMatch(md, /\| 21 \| Released \| Funded \|/);
    assert.match(md, /\(3 more in `load-report\.json`\)/);
  });
});
