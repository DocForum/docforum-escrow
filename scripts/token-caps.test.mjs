import assert from "node:assert/strict";
import test from "node:test";
import { renderDocsSection } from "./deploy-record.mjs";
import { parseTokenCaps } from "./token-caps.mjs";

const A = `C${"A".repeat(55)}`;
const B = `C${"B".repeat(55)}`;
const parse = (value) => parseTokenCaps(JSON.stringify(value));

test("accepts an empty list and keeps large quoted amounts exact", () => {
  assert.deepEqual(parseTokenCaps("[]"), []);
  const caps = [
    { token: A, max_amount: "12345678901234567890" },
    { token: B, max_amount: "0" },
  ];
  assert.deepEqual(parse(caps), caps);
});

test("rejects values that would deploy a different cap than intended", () => {
  assert.throws(() => parse([{ token: A, max_amount: 1000 }]), /quoted whole number/);
  assert.throws(() => parse([{ token: A, max_amount: "1.5" }]), /quoted whole number/);
  assert.throws(() => parse([{ token: A, max_amount: "-1" }]), /quoted whole number/);
  assert.throws(() => parse([{ token: A, max_amount: (1n << 127n).toString() }]), /i128/);
  assert.throws(
    () => parse([{ token: A, max_amount: "1" }, { token: A, max_amount: "2" }]),
    /repeats token/,
  );
});

test("rejects malformed input", () => {
  assert.throws(() => parseTokenCaps("nope"), /not valid JSON/);
  assert.throws(() => parse({ token: A }), /JSON array/);
  assert.throws(() => parse([null]), /must be an object/);
  assert.throws(() => parse([{ token: "GABC", max_amount: "1" }]), /contract address/);
  assert.throws(() => parse([{ token: A, max_amount: "1", maxAmount: "2" }]), /unknown field/);
});

const record = {
  network: "testnet", networkPassphrase: "Test", rpcUrl: "https://rpc.example", contractId: A,
  wasmHash: "a".repeat(64), gitSha: "0".repeat(40), deployedAt: "2026-12-30T00:00:00.000Z",
  uploadTxHash: null, deployTxHash: "2".repeat(64), allowedTokens: [], verification: [],
};

test("the deployment docs list the caps, and older records stay unchanged", () => {
  const capped = renderDocsSection({ ...record, tokenCaps: [{ token: A, maxAmount: "1000" }] });
  assert.ok(capped.includes(`| Constructor \`token_caps\` | \`${A}\`: 1000 |`));
  assert.ok(
    renderDocsSection({ ...record, tokenCaps: [] }).includes(
      "| Constructor `token_caps` | empty (no token is capped) |",
    ),
  );
  assert.ok(!renderDocsSection(record).includes("token_caps"));
});
