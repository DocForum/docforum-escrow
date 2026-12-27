import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-base";
import { describe, expect, it } from "vitest";

// The other tests import the mappings into plain Node, which has globals that
// SubQuery's sandbox lacks. This one runs the built bundle the way the indexer
// does, so an import that cannot load there fails here instead of on the first
// real event. It needs `npm run codegen && npm run build`, which CI runs first.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const built = existsSync(path.join(ROOT, "dist/index.js"));

const require = createRequire(import.meta.url);
// The sandbox module takes its logger at import time.
require("@subql/node-core/dist/logger").initLogger();
const { IndexerSandbox } = require("@subql/node-core/dist/indexer/sandbox") as {
  IndexerSandbox: new (
    option: Record<string, unknown>,
    config: Record<string, unknown>,
  ) => { securedExec(handler: string, args: unknown[]): Promise<void> };
};

const PAYER = Keypair.random().publicKey();
const PAYEE = Keypair.random().publicKey();
const TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const address = (value: string) => nativeToScVal(value, { type: "address" });
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u64 = (value: bigint) => nativeToScVal(value, { type: "u64" });
const u32 = (value: number) => xdr.ScVal.scvU32(value);
const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
const vec = (values: xdr.ScVal[]) => xdr.ScVal.scvVec(values);
const none = () => xdr.ScVal.scvVoid();

function sandbox() {
  const rows = new Map<string, Record<string, unknown>>();
  const store = {
    get: async (entity: string, id: string) => rows.get(`${entity}:${id}`),
    set: async (entity: string, id: string, data: Record<string, unknown>) => {
      rows.set(`${entity}:${id}`, { ...data });
    },
  };
  const instance = new IndexerSandbox(
    { root: ROOT, entry: "./dist/index.js", store, chainId: "test" },
    { subquery: ROOT, timeout: 30, unsafe: false },
  );
  const index = (topic: xdr.ScVal[], value: xdr.ScVal, ledger: number) =>
    instance.securedExec("handleEscrowEvent", [
      {
        type: "contract",
        contractId: TOKEN,
        topic,
        value,
        txHash: `tx-${ledger}`,
        id: `${ledger}-0`,
        ledgerClosedAt: "2026-01-01T00:00:00Z",
        ledger: { sequence: ledger },
      },
    ]);
  return { rows, index };
}

describe("built mappings in the SubQuery sandbox", () => {
  // Never skipped in CI, where a missing build is itself a failure.
  it.skipIf(!built && !process.env.CI)("indexes a snapshot and a contribution", async () => {
    const { rows, index } = sandbox();

    await index(
      [symbol("ESCROW"), symbol("created"), u64(7n)],
      vec([
        u32(2),
        vec([address(PAYER), address(PAYEE), address(TOKEN), i128(1_000n), nativeToScVal("invoice-1"), symbol("Funded")]),
        vec([vec([address(PAYER)]), u32(1)]),
        vec([u64(9_000n), address(PAYER)]),
        vec([none(), xdr.ScVal.scvBool(false), none(), xdr.ScVal.scvBool(true)]),
        vec([]),
        vec([none(), none()]),
        xdr.ScVal.scvBytes(Buffer.from("0aff", "hex")),
        none(),
      ]),
      100,
    );
    expect(rows.get("Escrow:7")).toMatchObject({
      payer: PAYER,
      payee: PAYEE,
      amount: 1_000n,
      conditionRef: "invoice-1",
      releasers: [PAYER],
      refundAfter: 9_000n,
      attester: "0aff",
      updatedLedger: 100n,
    });

    await index([symbol("contrib"), u64(7n)], vec([address(PAYEE), i128(50n), i128(1_050n)]), 101);
    expect(rows.get("Escrow:7")).toMatchObject({ amount: 1_050n });
    expect(rows.get(`Contribution:7-${PAYEE}`)).toMatchObject({ amount: 50n, refunded: false });
  });
});
