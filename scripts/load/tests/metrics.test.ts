import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FailureCounter,
  LatencyRecorder,
  classifyFailure,
  phaseResult,
  type FailureClass,
} from "../src/metrics.js";

// LatencyRecorder uses the nearest-rank percentile method:
//   index = max(0, min(n - 1, ceil((p / 100) * n) - 1))
// with minMs = sorted[0] (p0), maxMs = sorted[n - 1] (p100), and all reported
// values rounded to 2 decimal places via Math.round(v * 100) / 100.
describe("LatencyRecorder", () => {
  it("returns null on empty input", () => {
    const recorder = new LatencyRecorder();
    assert.equal(recorder.count, 0);
    assert.equal(recorder.stats(), null);
  });

  it("computes nearest-rank percentiles for 1 sample", () => {
    // n = 1, sorted = [42]
    // p0 (min): sorted[0] = 42
    // p50: ceil(0.50 * 1) - 1 = 1 - 1 = 0 -> 42
    // p90: ceil(0.90 * 1) - 1 = 1 - 1 = 0 -> 42
    // p99: ceil(0.99 * 1) - 1 = 1 - 1 = 0 -> 42
    // p100 (max): sorted[0] = 42
    // mean: 42 / 1 = 42
    const recorder = new LatencyRecorder();
    recorder.record(42);

    assert.equal(recorder.count, 1);
    assert.deepEqual(recorder.stats(), {
      count: 1,
      minMs: 42,
      p50Ms: 42,
      p90Ms: 42,
      p99Ms: 42,
      maxMs: 42,
      meanMs: 42,
    });
  });

  it("computes nearest-rank percentiles for 2 samples", () => {
    // n = 2, sorted = [10, 30]
    // p0 (min): sorted[0] = 10
    // p50: ceil(0.50 * 2) - 1 = 1 - 1 = 0 -> 10
    // p90: ceil(0.90 * 2) - 1 = 2 - 1 = 1 -> 30
    // p99: ceil(0.99 * 2) - 1 = 2 - 1 = 1 -> 30
    // p100 (max): sorted[1] = 30
    // mean: (10 + 30) / 2 = 20
    const recorder = new LatencyRecorder();
    recorder.record(10);
    recorder.record(30);

    assert.deepEqual(recorder.stats(), {
      count: 2,
      minMs: 10,
      p50Ms: 10,
      p90Ms: 30,
      p99Ms: 30,
      maxMs: 30,
      meanMs: 20,
    });
  });

  it("computes nearest-rank percentiles for an odd count (5 samples)", () => {
    // n = 5, sorted = [10, 20, 30, 40, 50]
    // p0 (min): sorted[0] = 10
    // p50: ceil(0.50 * 5) - 1 = ceil(2.5) - 1 = 3 - 1 = 2 -> 30
    // p90: ceil(0.90 * 5) - 1 = ceil(4.5) - 1 = 5 - 1 = 4 -> 50
    // p99: ceil(0.99 * 5) - 1 = ceil(4.95) - 1 = 5 - 1 = 4 -> 50
    // p100 (max): sorted[4] = 50
    // mean: (10 + 20 + 30 + 40 + 50) / 5 = 30
    const recorder = new LatencyRecorder();
    for (const v of [10, 20, 30, 40, 50]) recorder.record(v);

    assert.deepEqual(recorder.stats(), {
      count: 5,
      minMs: 10,
      p50Ms: 30,
      p90Ms: 50,
      p99Ms: 50,
      maxMs: 50,
      meanMs: 30,
    });
  });

  it("computes nearest-rank percentiles for an even count (10 samples)", () => {
    // n = 10, sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    // p0 (min): sorted[0] = 10
    // p50: ceil(0.50 * 10) - 1 = 5 - 1 = 4 -> 50
    // p90: ceil(0.90 * 10) - 1 = 9 - 1 = 8 -> 90
    // p99: ceil(0.99 * 10) - 1 = 10 - 1 = 9 -> 100
    // p100 (max): sorted[9] = 100
    // mean: 550 / 10 = 55
    const recorder = new LatencyRecorder();
    for (const v of [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) recorder.record(v);

    assert.deepEqual(recorder.stats(), {
      count: 10,
      minMs: 10,
      p50Ms: 50,
      p90Ms: 90,
      p99Ms: 100,
      maxMs: 100,
      meanMs: 55,
    });
  });

  it("handles unsorted input without mutating insertion semantics", () => {
    // Unsorted [50, 10, 40, 20, 30] -> sorted [10, 20, 30, 40, 50]
    // Same nearest-rank indices as the 5-sample odd-count case above.
    const recorder = new LatencyRecorder();
    for (const v of [50, 10, 40, 20, 30]) recorder.record(v);

    assert.deepEqual(recorder.stats(), {
      count: 5,
      minMs: 10,
      p50Ms: 30,
      p90Ms: 50,
      p99Ms: 50,
      maxMs: 50,
      meanMs: 30,
    });
  });

  it("handles duplicate values", () => {
    // n = 5, sorted = [25, 25, 25, 25, 100]
    // p0 (min): sorted[0] = 25
    // p50: ceil(0.50 * 5) - 1 = 2 -> 25
    // p90: ceil(0.90 * 5) - 1 = 4 -> 100
    // p99: ceil(0.99 * 5) - 1 = 4 -> 100
    // p100 (max): sorted[4] = 100
    // mean: (25 * 4 + 100) / 5 = 40
    const recorder = new LatencyRecorder();
    for (const v of [25, 100, 25, 25, 25]) recorder.record(v);

    assert.deepEqual(recorder.stats(), {
      count: 5,
      minMs: 25,
      p50Ms: 25,
      p90Ms: 100,
      p99Ms: 100,
      maxMs: 100,
      meanMs: 40,
    });
  });

  it("distinguishes p0 (min), p50, p90, p99, and p100 (max) on 100 samples", () => {
    // n = 100, sorted = [1, 2, ..., 100]
    // p0 (min): sorted[0] = 1
    // p50: ceil(0.50 * 100) - 1 = 50 - 1 = 49 -> 50
    // p90: ceil(0.90 * 100) - 1 = 90 - 1 = 89 -> 90
    // p99: ceil(0.99 * 100) - 1 = 99 - 1 = 98 -> 99
    // p100 (max): sorted[99] = 100
    // mean: (100 * 101 / 2) / 100 = 50.5
    const recorder = new LatencyRecorder();
    for (let i = 100; i >= 1; i -= 1) recorder.record(i);

    assert.deepEqual(recorder.stats(), {
      count: 100,
      minMs: 1,
      p50Ms: 50,
      p90Ms: 90,
      p99Ms: 99,
      maxMs: 100,
      meanMs: 50.5,
    });
  });

  it("rounds p0 (min), p100 (max), and mean to 2 decimal places", () => {
    // n = 3, sorted = [1.234, 5.555, 9.876]
    // p0 (min): round(1.234) = 1.23
    // p50: ceil(0.50 * 3) - 1 = 2 - 1 = 1 -> round(5.555) = 5.56
    // p90: ceil(0.90 * 3) - 1 = 3 - 1 = 2 -> round(9.876) = 9.88
    // p99: ceil(0.99 * 3) - 1 = 3 - 1 = 2 -> round(9.876) = 9.88
    // p100 (max): round(9.876) = 9.88
    // mean: (1.234 + 5.555 + 9.876) / 3 = 16.665 / 3 = 5.555 -> round = 5.56
    const recorder = new LatencyRecorder();
    for (const v of [9.876, 1.234, 5.555]) recorder.record(v);

    assert.deepEqual(recorder.stats(), {
      count: 3,
      minMs: 1.23,
      p50Ms: 5.56,
      p90Ms: 9.88,
      p99Ms: 9.88,
      maxMs: 9.88,
      meanMs: 5.56,
    });
  });
});

describe("classifyFailure", () => {
  const cases: Array<{ expected: FailureClass; label: string; inputs: unknown[] }> = [
    {
      expected: "sequence",
      label: "sequence number contention",
      inputs: [
        new Error("Transaction submission failed: tx_bad_seq"),
        "txBadSeq: account sequence number mismatch",
        new Error(JSON.stringify({ status: "ERROR", errorResult: "bad sequence" })),
      ],
    },
    {
      expected: "rpc-throughput",
      label: "RPC rate limit / overload",
      inputs: [
        new Error("RPC returned status TRY_AGAIN_LATER"),
        "HTTP 429 Too Many Requests",
        new Error("Request failed: server overloaded"),
        new Error(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "rate limit exceeded" } })),
      ],
    },
    {
      expected: "confirmation-timeout",
      label: "confirmation polling timeout",
      inputs: [
        new Error("Transaction timed out waiting for confirmation"),
        "Transaction still pending in mempool",
        new Error("getTransaction returned NOT_FOUND / not found"),
      ],
    },
    {
      expected: "insufficient-funds",
      label: "insufficient balance / fee",
      inputs: [
        new Error("Transaction failed: op_underfunded"),
        "tx_insufficient_balance",
        new Error("Account has insufficient balance for transfer"),
      ],
    },
    {
      expected: "contract-rejection",
      label: "Soroban contract error",
      inputs: [
        new Error("HostError: Error(Contract, #3)"),
        "Escrow rejection: Unauthorized caller",
        new Error("Simulation failed: NotFunded"),
        "TokenNotAllowed",
      ],
    },
    {
      expected: "malformed",
      label: "malformed request / XDR",
      inputs: [
        new Error("Failed to decode XDR transaction envelope"),
        "HTTP 400 Bad Request",
        new Error("Invalid parameter supplied"),
      ],
    },
    {
      expected: "other",
      label: "unknown / unclassified error",
      inputs: [
        new Error("ECONNRESET: socket hang up"),
        "something completely unexpected",
        42,
      ],
    },
  ];

  for (const { expected, label, inputs } of cases) {
    it(`classifies ${expected} (${label})`, () => {
      for (const input of inputs) {
        assert.equal(classifyFailure(input), expected, `Expected "${expected}" for input: ${String(input)}`);
      }
    });
  }

  it("classifies plain-object JSON-RPC error payloads", () => {
    const rpcPayload = { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "TRY_AGAIN_LATER" } };
    assert.equal(classifyFailure(rpcPayload), "rpc-throughput");
  });

  it("falls back to String(error) on circular objects without throwing", () => {
    const circular: Record<string, unknown> = { message: "TRY_AGAIN_LATER" };
    circular.self = circular;
    assert.equal(classifyFailure(circular), "other");
  });
});

describe("FailureCounter and phaseResult", () => {
  it("aggregates failures per class and caps examples at 5", () => {
    const counter = new FailureCounter();
    counter.record("create", new Error("tx_bad_seq"));
    counter.record("create", new Error("tx_bad_seq"));
    counter.record("create", new Error("HTTP 429 Too Many Requests"));
    counter.record("settle", new Error("HostError: Error(Contract, #3)"));
    counter.record("settle", new Error("Transaction timed out"));
    counter.record("settle", new Error("ECONNRESET"));

    assert.equal(counter.count, 6);
    assert.deepEqual(counter.asObject(), {
      sequence: 2,
      "rpc-throughput": 1,
      "contract-rejection": 1,
      "confirmation-timeout": 1,
      other: 1,
    });
    assert.equal(counter.examples.length, 5);
    assert.deepEqual(counter.examples[0], {
      phase: "create",
      classification: "sequence",
      message: "tx_bad_seq",
    });
  });

  it("truncates failure example messages to 400 characters", () => {
    const counter = new FailureCounter();
    const longMsg = "x".repeat(500);
    counter.record("create", new Error(longMsg));
    assert.equal(counter.examples[0]!.message.length, 400);
  });

  it("aggregates successes, failures, throughput, and latency in phaseResult", () => {
    // 10 attempted, 8 succeeded (durations 100..800 ms), 2 failed, duration 2000 ms
    // throughput = round((8 / 2000) * 1000) = 4 op/s
    // latency (n = 8, sorted [100, 200, 300, 400, 500, 600, 700, 800]):
    //   min = 100, p50 = idx ceil(4)-1 = 3 -> 400,
    //   p90 = idx ceil(7.2)-1 = 7 -> 800, p99 = idx 7 -> 800,
    //   max = 800, mean = 3600 / 8 = 450
    const recorder = new LatencyRecorder();
    for (const ms of [800, 100, 700, 200, 600, 300, 500, 400]) {
      recorder.record(ms);
    }

    const result = phaseResult("create", 10, recorder, 2_000);
    assert.deepEqual(result, {
      name: "create",
      attempted: 10,
      succeeded: 8,
      failed: 2,
      durationMs: 2_000,
      throughputPerSecond: 4,
      latency: {
        count: 8,
        minMs: 100,
        p50Ms: 400,
        p90Ms: 800,
        p99Ms: 800,
        maxMs: 800,
        meanMs: 450,
      },
    });
  });

  it("returns 0 throughput when durationMs is 0 and null latency when no samples succeeded", () => {
    const recorder = new LatencyRecorder();
    const result = phaseResult("settle", 5, recorder, 0);
    assert.deepEqual(result, {
      name: "settle",
      attempted: 5,
      succeeded: 0,
      failed: 5,
      durationMs: 0,
      throughputPerSecond: 0,
      latency: null,
    });
  });
});
