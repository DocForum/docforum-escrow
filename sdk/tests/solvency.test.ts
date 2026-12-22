import { afterEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import {
  EscrowClient,
  EventCursorExpiredError,
  type Escrow,
  type EscrowEvent,
} from "../src/index.js";
import { NotFoundError } from "../src/errors.js";
import {
  checkSolvency,
  formatSolvencyPrometheus,
  SolvencyHistoryIncompleteError,
  type CheckSolvencyResult,
  type SolvencyBalanceSource,
} from "../src/solvency.js";

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const tokenA = StrKey.encodeContract(Buffer.alloc(32, 2));
const tokenB = StrKey.encodeContract(Buffer.alloc(32, 3));
const rpcUrl = "https://rpc.example.test";

function fundedEscrow(token: string, amount: bigint): Escrow {
  return {
    payer: "GPAYER",
    payee: "GPAYEE",
    token,
    amount,
    conditionRef: "test-record",
    releasers: ["GRELEASER"],
    threshold: 1,
    notifyPayee: false,
    refundTo: "GPAYER",
    requiresAcceptance: false,
    status: "Funded",
  };
}

function createdEvent(escrowId: bigint, ledger = 42): EscrowEvent {
  return {
    type: "created",
    escrowId,
    ledger,
    cursor: `ledger-${ledger}:tx-0:event-0`,
    transactionHash: "a".repeat(64),
    data: 0n,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("checkSolvency", () => {
  it("checks every token through the on-chain view and reports solvent", async () => {
    const getSolvency = vi.spyOn(EscrowClient.prototype, "getSolvency").mockImplementation(async (token: string) => {
      if (token === tokenA) return { balance: 1000n, liabilities: 400n, solvent: true };
      return { balance: 500n, liabilities: 500n, solvent: true };
    });

    const result = await checkSolvency({ contractId, tokens: [tokenA, tokenB], rpcUrl });

    expect(getSolvency).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      contractId,
      tokens: [
        { token: tokenA, balance: 1000n, liabilities: 400n, solvent: true, source: "on-chain" },
        { token: tokenB, balance: 500n, liabilities: 500n, solvent: true, source: "on-chain" },
      ],
      solvent: true,
      shortfalls: [],
    });
  });

  it("reports a shortfall per token", async () => {
    vi.spyOn(EscrowClient.prototype, "getSolvency").mockImplementation(async (token: string) => {
      if (token === tokenA) return { balance: 1000n, liabilities: 400n, solvent: true };
      return { balance: 100n, liabilities: 250n, solvent: false };
    });

    const result = await checkSolvency({ contractId, tokens: [tokenA, tokenB], rpcUrl });

    expect(result.solvent).toBe(false);
    expect(result.shortfalls).toEqual([{ token: tokenB, shortfall: 150n }]);
    expect(result.tokens[1]).toMatchObject({ token: tokenB, solvent: false, source: "on-chain" });
  });

  it("rebuilds liabilities from events when the deployment predates the solvency view", async () => {
    vi.spyOn(EscrowClient.prototype, "getSolvency").mockRejectedValue(
      new Error("contract call failed: Error(WasmVm, MissingValue)"),
    );
    const getEvents = vi.spyOn(EscrowClient.prototype, "getEvents").mockResolvedValue({
      events: [createdEvent(1n), createdEvent(2n)],
      nextCursor: "cursor-2",
    });
    vi.spyOn(EscrowClient.prototype, "getEscrow").mockImplementation(async (escrowId: bigint) => {
      if (escrowId === 1n) return fundedEscrow(tokenA, 300n);
      throw new NotFoundError();
    });
    const balanceSource: SolvencyBalanceSource = {
      getTokenBalance: async (token: string) => (token === tokenA ? 1000n : 100n),
    };

    const result = await checkSolvency({ contractId, tokens: [tokenA, tokenB], rpcUrl, balanceSource });

    expect(getEvents).toHaveBeenCalledWith({ fromLedger: 1, types: ["created"] });
    expect(result).toEqual({
      contractId,
      tokens: [
        { token: tokenA, balance: 1000n, liabilities: 300n, solvent: true, source: "events" },
        { token: tokenB, balance: 100n, liabilities: 0n, solvent: true, source: "events" },
      ],
      solvent: true,
      shortfalls: [],
    });
  });

  it("flags a simulated clawback shortfall rebuilt from events", async () => {
    vi.spyOn(EscrowClient.prototype, "getSolvency").mockRejectedValue(
      new Error("non-existent contract function solvency"),
    );
    vi.spyOn(EscrowClient.prototype, "getEvents").mockResolvedValue({
      events: [createdEvent(1n)],
      nextCursor: "cursor-2",
    });
    vi.spyOn(EscrowClient.prototype, "getEscrow").mockResolvedValue(fundedEscrow(tokenA, 300n));
    const balanceSource: SolvencyBalanceSource = {
      getTokenBalance: async () => 100n,
    };

    const result = await checkSolvency({ contractId, tokens: [tokenA], rpcUrl, balanceSource });

    expect(result.solvent).toBe(false);
    expect(result.shortfalls).toEqual([{ token: tokenA, shortfall: 200n }]);
    expect(result.tokens[0]).toMatchObject({ token: tokenA, balance: 100n, liabilities: 300n, source: "events" });
  });

  it("throws instead of understating liabilities when event history is incomplete", async () => {
    vi.spyOn(EscrowClient.prototype, "getSolvency").mockRejectedValue(
      new Error("non-existent contract function solvency"),
    );
    vi.spyOn(EscrowClient.prototype, "getEvents").mockRejectedValue(new EventCursorExpiredError());

    await expect(checkSolvency({ contractId, tokens: [tokenA], rpcUrl })).rejects.toBeInstanceOf(
      SolvencyHistoryIncompleteError,
    );
  });

  it("rejects invalid addresses, an empty token list, and a bad fromLedger", async () => {
    await expect(checkSolvency({ contractId: "not-an-address", tokens: [tokenA] })).rejects.toThrow(TypeError);
    await expect(checkSolvency({ contractId, tokens: [] })).rejects.toThrow(TypeError);
    await expect(checkSolvency({ contractId, tokens: [tokenA], fromLedger: 0 })).rejects.toThrow(RangeError);
  });
});

describe("formatSolvencyPrometheus (#556)", () => {
  it("renders valid Prometheus text exposition metrics with exact i128 integers", () => {
    const hugeBalance = 170_141_183_460_469_231_731_687_303_715_884_105_727n;
    const hugeLiabilities = 170_141_183_460_469_231_731_687_303_715_884_105_000n;
    const report: CheckSolvencyResult = {
      contractId,
      solvent: false,
      tokens: [
        { token: tokenA, balance: hugeBalance, liabilities: hugeLiabilities, solvent: true, source: "on-chain" },
        { token: tokenB, balance: 100n, liabilities: 250n, solvent: false, source: "on-chain" },
      ],
      shortfalls: [{ token: tokenB, shortfall: 150n }],
    };

    const text = formatSolvencyPrometheus(report, { timestampSeconds: 1_700_000_000 });
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);

    // Each metric family appears once with HELP + TYPE
    expect(text.match(/^# HELP docforum_escrow_token_balance /gm)).toHaveLength(1);
    expect(text.match(/^# TYPE docforum_escrow_token_balance gauge$/gm)).toHaveLength(1);
    expect(text.match(/^# TYPE docforum_escrow_token_liabilities gauge$/gm)).toHaveLength(1);
    expect(text.match(/^# TYPE docforum_escrow_token_shortfall gauge$/gm)).toHaveLength(1);
    expect(text.match(/^# TYPE docforum_escrow_solvent gauge$/gm)).toHaveLength(1);
    expect(text.match(/^# TYPE docforum_escrow_check_timestamp_seconds gauge$/gm)).toHaveLength(1);

    // Exact i128 values without float precision loss
    expect(text).toContain(
      `docforum_escrow_token_balance{contract="${contractId}",token="${tokenA}"} ${hugeBalance.toString()}`,
    );
    expect(text).toContain(
      `docforum_escrow_token_liabilities{contract="${contractId}",token="${tokenA}"} ${hugeLiabilities.toString()}`,
    );
    expect(text).toContain(
      `docforum_escrow_token_shortfall{contract="${contractId}",token="${tokenA}"} 0`,
    );
    expect(text).toContain(
      `docforum_escrow_token_shortfall{contract="${contractId}",token="${tokenB}"} 150`,
    );
    expect(text).toContain(
      `docforum_escrow_solvent{contract="${contractId}",token="${tokenA}"} 1`,
    );
    expect(text).toContain(
      `docforum_escrow_solvent{contract="${contractId}",token="${tokenB}"} 0`,
    );
    expect(text).toContain(
      `docforum_escrow_check_timestamp_seconds{contract="${contractId}"} 1700000000`,
    );
  });

  it("escapes backslashes, double quotes, and newlines in label values", () => {
    const report: CheckSolvencyResult = {
      contractId: 'C"test\\id\nline',
      solvent: true,
      tokens: [
        { token: 'T\\quote"\nend', balance: 10n, liabilities: 5n, solvent: true, source: "on-chain" },
      ],
      shortfalls: [],
    };
    const text = formatSolvencyPrometheus(report, { timestampSeconds: 42 });
    expect(text).toContain(
      'docforum_escrow_token_balance{contract="C\\"test\\\\id\\nline",token="T\\\\quote\\"\\nend"} 10',
    );
    expect(text).toContain(
      'docforum_escrow_check_timestamp_seconds{contract="C\\"test\\\\id\\nline"} 42',
    );
  });

  it("rejects invalid timestampSeconds", () => {
    const report: CheckSolvencyResult = { contractId, solvent: true, tokens: [], shortfalls: [] };
    expect(() => formatSolvencyPrometheus(report, { timestampSeconds: -1 })).toThrow(RangeError);
    expect(() => formatSolvencyPrometheus(report, { timestampSeconds: 1.5 })).toThrow(RangeError);
    expect(() => formatSolvencyPrometheus(report, { timestampSeconds: Number.NaN })).toThrow(RangeError);
  });
});
