import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import type { Escrow } from "../../sdk/src/index.js";
import { MAINNET_NETWORK_PASSPHRASE, TESTNET_NETWORK_PASSPHRASE } from "../src/inputs.js";
import { escrowToJson, explorerTxUrl, summaryMarkdown } from "../src/summary.js";

const PAYER = Keypair.random().publicKey();
const PAYEE = Keypair.random().publicKey();
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 2));
const HASH = "ab".repeat(32);

const escrow: Escrow = {
  payer: PAYER,
  payee: PAYEE,
  token: TOKEN,
  amount: 123456789012345678901234567890n, // far beyond Number.MAX_SAFE_INTEGER
  conditionRef: "internal-ticket-4711",
  releasers: [PAYER],
  threshold: 1,
  refundAfter: 1_800_000_000n,
  notifyPayee: false,
  refundTo: PAYER,
  requiresAcceptance: false,
  status: "Funded",
};

describe("escrowToJson", () => {
  it("serialises bigints as strings without losing precision", () => {
    const parsed = JSON.parse(escrowToJson(escrow));
    expect(parsed.amount).toBe("123456789012345678901234567890");
    expect(parsed.refundAfter).toBe("1800000000");
    expect(parsed.releasers).toEqual([PAYER]);
    expect(parsed.status).toBe("Funded");
  });

  it("omits fields that are undefined and is valid JSON null for a reclaimed record", () => {
    expect(JSON.parse(escrowToJson(escrow))).not.toHaveProperty("releaseNotBefore");
    expect(escrowToJson(null)).toBe("null");
  });
});

describe("explorerTxUrl", () => {
  it("links testnet transactions and nothing else", () => {
    expect(explorerTxUrl(TESTNET_NETWORK_PASSPHRASE, HASH)).toBe(`https://stellar.expert/explorer/testnet/tx/${HASH}`);
    expect(explorerTxUrl(MAINNET_NETWORK_PASSPHRASE, HASH)).toBeUndefined();
    expect(explorerTxUrl("Standalone Network ; February 2017", HASH)).toBeUndefined();
  });
});

describe("summaryMarkdown", () => {
  const run = { mode: "release", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrowId: 9n, status: "Released", txHash: HASH };

  it("writes mode, escrow id, status and a linked transaction hash for a write mode", () => {
    const md = summaryMarkdown(run);
    expect(md).toContain("| Mode | `release` |");
    expect(md).toContain("| Escrow id | `9` |");
    expect(md).toContain("| Status | `Released` |");
    expect(md).toContain(`| Transaction | [${HASH}](https://stellar.expert/explorer/testnet/tx/${HASH}) |`);
  });

  it("shows the hash without a link when there is no explorer for the network", () => {
    expect(summaryMarkdown({ ...run, networkPassphrase: "Standalone Network ; February 2017" })).toContain(`| Transaction | \`${HASH}\` |`);
  });

  it("writes a status-only summary with no transaction", () => {
    const md = summaryMarkdown({ mode: "status", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrowId: 9n, status: "Funded" });
    expect(md).toContain("| Status | `Funded` |");
    expect(md).not.toContain("Transaction");
  });

  it("lists parties, amount and deadlines for show", () => {
    const md = summaryMarkdown({ mode: "show", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrowId: 9n, status: "Funded", escrow });
    expect(md).toContain(`| Payer | \`${PAYER}\` |`);
    expect(md).toContain(`| Payee | \`${PAYEE}\` |`);
    expect(md).toContain("| Amount | `123456789012345678901234567890` |");
    expect(md).toContain("| Refund after | 1800000000 (2027-01-15T08:00:00.000Z) |");
    expect(md).toContain("| Release not before | none |");
  });

  it("keeps condition-ref out of the summary unless the workflow opts in", () => {
    const shown = { mode: "show", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrowId: 9n, status: "Funded", escrow };
    expect(summaryMarkdown(shown)).not.toContain("internal-ticket-4711");
    expect(summaryMarkdown({ ...shown, includeConditionRef: true })).toContain("| Condition ref | `internal-ticket-4711` |");
  });

  it("explains a reclaimed record", () => {
    const md = summaryMarkdown({ mode: "show", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrowId: 9n, status: "Released", escrow: null });
    expect(md).toContain("reclaimed after settlement");
    expect(md).not.toContain("Payer");
  });

  it("escapes table-breaking characters in values", () => {
    const md = summaryMarkdown({ mode: "show", networkPassphrase: TESTNET_NETWORK_PASSPHRASE, escrow: { ...escrow, conditionRef: "a|b\nc" }, includeConditionRef: true });
    expect(md).toContain("| Condition ref | `a\\|b c` |");
  });
});
