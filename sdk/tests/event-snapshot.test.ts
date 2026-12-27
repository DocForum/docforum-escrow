import { describe, expect, it } from "vitest";
import { Keypair, StrKey, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import { ESCROW_EVENT_SCHEMA_VERSION, decodeEscrowSnapshot } from "../src/index.js";

const account = () => Keypair.random().publicKey();
const PAYER = account();
const PAYEE = account();
const SECOND = account();
const RELEASER = account();
const SPONSOR = account();
const FEE = account();
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 7));

const address = (v: string) => nativeToScVal(v, { type: "address" });
const u32 = (v: number) => nativeToScVal(v, { type: "u32" });
const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const vec = (v: xdr.ScVal[]) => xdr.ScVal.scvVec(v);
const sym = (v: string) => xdr.ScVal.scvSymbol(v);
const bool = (v: boolean) => xdr.ScVal.scvBool(v);
const none = () => xdr.ScVal.scvVoid();
const native = (v: xdr.ScVal) => scValToNative(v);

function v2(opts: { version?: number; payees?: [string, number][]; attester?: Buffer; spender?: string; extra?: xdr.ScVal[] } = {}) {
  return vec([
    u32(opts.version ?? 2),
    vec([address(PAYER), address(PAYEE), address(TOKEN), i128(600n), nativeToScVal("ref-1", { type: "string" }), sym("Funded")]),
    vec([vec([address(RELEASER)]), u32(1)]),
    vec([u64(5_000n), address(SPONSOR)]),
    vec([u64(2_000n), bool(false), none(), bool(false)]),
    vec((opts.payees ?? []).map(([p, bps]) => vec([address(p), u32(bps)]))),
    vec([address(FEE), u32(250)]),
    opts.attester ? xdr.ScVal.scvBytes(opts.attester) : none(),
    opts.spender ? address(opts.spender) : none(),
    ...(opts.extra ?? []),
  ]);
}

function v1(withFee: boolean) {
  const parts = [
    address(PAYER), address(PAYEE), address(TOKEN), i128(600n), nativeToScVal("ref-1", { type: "string" }),
    vec([address(RELEASER)]), u32(1), u64(5_000n), bool(false), bool(false), none(), sym("Released"),
  ];
  if (withFee) parts.push(vec([address(FEE), u32(250)]));
  return vec(parts);
}

describe("decodeEscrowSnapshot", () => {
  it("decodes every field of a schema-2 payload", () => {
    const snap = decodeEscrowSnapshot(native(v2({ attester: Buffer.alloc(32, 0xab), spender: SECOND })));
    expect(ESCROW_EVENT_SCHEMA_VERSION).toBe(2);
    expect(snap).toEqual({
      schemaVersion: 2,
      payer: PAYER,
      payee: PAYEE,
      token: TOKEN,
      amount: 600n,
      conditionRef: "ref-1",
      status: "Funded",
      releasers: [RELEASER],
      threshold: 1,
      refundAfter: 5_000n,
      refundTo: SPONSOR,
      releaseNotBefore: 2_000n,
      notifyPayee: false,
      requiresAcceptance: false,
      feeRecipient: FEE,
      feeBps: 250,
      payees: [{ payee: PAYEE, basisPoints: 10_000 }],
      attester: "ab".repeat(32),
      spender: SECOND,
    });
  });

  it("keeps split shares in order", () => {
    const snap = decodeEscrowSnapshot(native(v2({ payees: [[PAYEE, 6_000], [SECOND, 4_000]] })));
    expect(snap?.schemaVersion === 2 && snap.payees).toEqual([
      { payee: PAYEE, basisPoints: 6_000 },
      { payee: SECOND, basisPoints: 4_000 },
    ]);
  });

  it("ignores values a later schema appends", () => {
    const snap = decodeEscrowSnapshot(native(v2({ extra: [u64(1n)] })));
    expect(snap?.schemaVersion).toBe(2);
  });

  it("decodes the 13- and 12-field schema-1 layouts", () => {
    expect(decodeEscrowSnapshot(native(v1(true)))).toMatchObject({ schemaVersion: 1, status: "Released", feeRecipient: FEE, feeBps: 250, refundAfter: 5_000n });
    const old = decodeEscrowSnapshot(native(v1(false)));
    expect(old).toMatchObject({ schemaVersion: 1, payer: PAYER });
    expect(old).not.toHaveProperty("feeBps");
    expect(old).not.toHaveProperty("refundTo");
  });

  it("rejects an unknown version and malformed payloads instead of mis-reading them", () => {
    expect(decodeEscrowSnapshot(native(v2({ version: 3 })))).toBeUndefined();
    expect(decodeEscrowSnapshot(native(vec([u32(2), vec([address(PAYER)])])))).toBeUndefined();
    expect(decodeEscrowSnapshot(native(vec([sym("short")])))).toBeUndefined();
    expect(decodeEscrowSnapshot("nope")).toBeUndefined();
  });
});
