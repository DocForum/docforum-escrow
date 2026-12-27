import assert from "node:assert/strict";
import test from "node:test";
import type { rpc } from "@stellar/stellar-sdk";
import { isConfirmedFootprintFailure, retryFootprintFailure } from "../src/retry.js";

const diagnostic = "trying to access contract data key outside of the footprint";
const result = (status: string, content: string) => ({
  status, resultMetaXdr: { toXDR: () => Buffer.from(content) },
}) as unknown as rpc.Api.GetTransactionResponse;

test("only a confirmed stale-footprint failure is eligible", () => {
  assert.equal(isConfirmedFootprintFailure(result("FAILED", diagnostic)), true);
  assert.equal(isConfirmedFootprintFailure(result("FAILED", "contract rejection")), false);
  assert.equal(isConfirmedFootprintFailure(result("SUCCESS", diagnostic)), false);
  assert.equal(isConfirmedFootprintFailure(result("NOT_FOUND", diagnostic)), false);
});

test("a confirmed rollback retries and measures the wait", async () => {
  let attempts = 0;
  let retries = 0;
  let waits = 0;
  const value = await retryFootprintFailure(
    async () => { if (++attempts < 3) throw new Error("failed"); return 42; },
    async () => true,
    () => { retries++; },
    async () => { waits++; },
  );
  assert.deepEqual([value, attempts, retries, waits], [42, 3, 2, 2]);
});

test("unconfirmed result never resubmits", async () => {
  let attempts = 0;
  const error = new Error("unknown outcome");
  await assert.rejects(retryFootprintFailure(
    async () => { attempts++; throw error; },
    async () => false,
    () => assert.fail("must not retry"),
  ), error);
  assert.equal(attempts, 1);
});

test("retry budget is bounded", async () => {
  let attempts = 0;
  await assert.rejects(retryFootprintFailure(
    async () => { attempts++; throw new Error("stale"); },
    async () => true,
    () => {},
    async () => {},
  ), /stale/);
  assert.equal(attempts, 251);
});
