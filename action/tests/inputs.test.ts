import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { MAINNET_NETWORK_PASSPHRASE, parseInputs } from "../src/inputs.js";

const contract = (byte: number) => StrKey.encodeContract(Buffer.alloc(32, byte));
const CONTRACT_ID = contract(1);
const TOKEN = contract(2);
const PAYEE = Keypair.random().publicKey();
const RELEASER = Keypair.random().publicKey();
const SIGNER_SECRET = Keypair.random().secret();
const NOW = 1_800_000_000; // fixed wall clock so refund-after cases are deterministic

const base = { mode: "status", "contract-id": CONTRACT_ID, "escrow-id": "42" };
const create = {
  mode: "create",
  "contract-id": CONTRACT_ID,
  "signer-secret": SIGNER_SECRET,
  payee: PAYEE,
  token: TOKEN,
  amount: "1000",
  "condition-ref": "merge:1",
  "refund-after": String(NOW + 3600),
};
const parse = (raw: Record<string, string | undefined>) => parseInputs(raw, NOW);

describe("parseInputs", () => {
  it("parses status and defaults to testnet", () => {
    expect(parse(base)).toMatchObject({ mode: "status", escrowId: 42n, rpcUrl: "https://soroban-testnet.stellar.org" });
  });

  it("requires create fields and parses integer values", () => {
    expect(parse(create)).toMatchObject({ amount: 1000n, refundAfter: BigInt(NOW + 3600) });
  });

  it("rejects malformed or unsafe configuration", () => {
    expect(() => parse({ ...base, "escrow-id": "-1" })).toThrow("non-negative");
    expect(() => parse({ ...base, "network-passphrase": MAINNET_NETWORK_PASSPHRASE })).toThrow("Mainnet");
    expect(() => parse({ mode: "release", "contract-id": CONTRACT_ID, "escrow-id": "42" })).toThrow("signer-secret");
  });
});

describe("show mode", () => {
  it("needs only contract-id and escrow-id, with no signer", () => {
    expect(parse({ ...base, mode: "show" })).toMatchObject({ mode: "show", escrowId: 42n, summaryConditionRef: false });
  });

  it("requires escrow-id", () => {
    expect(() => parse({ mode: "show", "contract-id": CONTRACT_ID })).toThrow("Missing required input for show mode: escrow-id");
  });

  it("opts in to condition-ref in the summary only with true", () => {
    expect(parse({ ...base, mode: "show", "summary-condition-ref": "true" }).summaryConditionRef).toBe(true);
    expect(parse({ ...base, mode: "show", "summary-condition-ref": "false" }).summaryConditionRef).toBe(false);
    expect(() => parse({ ...base, mode: "show", "summary-condition-ref": "yes" })).toThrow("summary-condition-ref");
  });

  it("lists show among the valid modes", () => {
    expect(() => parse({ ...base, mode: "nope" })).toThrow("create, release, refund, show, status");
  });
});

describe("address and id validation (before any network call)", () => {
  it("accepts a G account or a C contract for payee and releaser", () => {
    expect(parse({ ...create, payee: contract(3), releaser: RELEASER })).toMatchObject({ payee: contract(3), releaser: RELEASER });
    expect(parse({ ...create, releaser: contract(4) })).toMatchObject({ releaser: contract(4) });
  });

  it("rejects a contract-id that is not a C strkey, in every mode", () => {
    expect(() => parse({ ...base, "contract-id": "CABC" })).toThrow("contract-id must be a contract address");
    expect(() => parse({ ...base, "contract-id": PAYEE })).toThrow("contract-id must be a contract address");
    expect(() => parse({ ...create, "contract-id": "CABC" })).toThrow("contract-id");
    expect(() => parse({ mode: "release", "contract-id": "nope", "signer-secret": SIGNER_SECRET, "escrow-id": "1" })).toThrow("contract-id");
  });

  it("rejects a token that is not a C strkey", () => {
    expect(() => parse({ ...create, token: "CToken" })).toThrow("token must be a contract address");
    expect(() => parse({ ...create, token: PAYEE })).toThrow("token must be a contract address");
  });

  it("rejects a payee that is not a G or C strkey", () => {
    expect(() => parse({ ...create, payee: "GPayee" })).toThrow("payee must be an account or contract address");
  });

  it("rejects a releaser that is not a G or C strkey", () => {
    expect(() => parse({ ...create, releaser: "GReleaser" })).toThrow("releaser must be an account or contract address");
  });

  it("rejects a payee equal to the escrow contract", () => {
    expect(() => parse({ ...create, payee: CONTRACT_ID })).toThrow("payee must not be the escrow contract");
  });

  it("rejects a refund-after that is not in the future", () => {
    expect(() => parse({ ...create, "refund-after": String(NOW - 1) })).toThrow("refund-after must be a future");
    expect(() => parse({ ...create, "refund-after": String(NOW) })).toThrow("refund-after must be a future");
    expect(parse({ ...create, "refund-after": String(NOW + 1) }).refundAfter).toBe(BigInt(NOW + 1));
  });

  it("only checks refund-after against the clock in create mode", () => {
    expect(parse({ ...base, "refund-after": "1" })).toMatchObject({ mode: "status" });
  });

  it("rejects a condition-ref over 64 bytes, counting UTF-8 bytes not characters", () => {
    expect(parse({ ...create, "condition-ref": "a".repeat(64) }).conditionRef).toHaveLength(64);
    expect(() => parse({ ...create, "condition-ref": "a".repeat(65) })).toThrow("condition-ref must be at most 64 bytes");
    // 33 two-byte characters: 33 code units but 66 bytes.
    expect(() => parse({ ...create, "condition-ref": "é".repeat(33) })).toThrow("condition-ref must be at most 64 bytes");
  });

  it("does not make status or show stricter than contract-id and escrow-id", () => {
    const loose = { ...base, payee: "garbage", token: "garbage", releaser: "garbage", "condition-ref": "x".repeat(200) };
    expect(parse(loose)).toMatchObject({ mode: "status" });
    expect(parse({ ...loose, mode: "show" })).toMatchObject({ mode: "show" });
  });

  it("never echoes the signer secret or a rejected value in an error", () => {
    // A secret pasted into the wrong field must not reach the workflow log.
    for (const field of ["payee", "token", "releaser", "contract-id"] as const) {
      const raw = { ...create, [field]: SIGNER_SECRET };
      let message = "";
      try {
        parse(raw);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, field).toContain(field);
      expect(message, field).not.toContain(SIGNER_SECRET);
    }
  });
});
