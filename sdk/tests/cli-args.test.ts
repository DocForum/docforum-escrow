import { afterEach, describe, expect, it } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import { AmountError, clearTokenInfoCache, type TokenInfoSource } from "../src/amounts.js";
import { parseArgs, parseOutputFormat, parseUnitsOption } from "../src/cli-args.js";
import {
  formatCliAmount,
  formatShowText,
  formatSolvencyText,
  parseCliAmount,
} from "../src/cli-amounts.js";
import type { EscrowData } from "../src/generated/contract-client.js";
import type { CheckSolvencyResult } from "../src/solvency.js";

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const tokenXlm = StrKey.encodeContract(Buffer.alloc(32, 2));
const tokenUsdc = StrKey.encodeContract(Buffer.alloc(32, 3));
const tokenNonSac = StrKey.encodeContract(Buffer.alloc(32, 4));

const mockSource: TokenInfoSource = {
  async getTokenInfo(address: string) {
    if (address === tokenXlm) return { decimals: 7, symbol: "XLM", name: "Stellar Lumens" };
    if (address === tokenUsdc) return { decimals: 6, symbol: "USDC", name: "USD Coin" };
    throw new Error("missing decimals() view");
  },
};

afterEach(() => {
  clearTokenInfoCache();
});

describe("CLI argument parsing", () => {
  it("parses a command, valued options, and boolean flags", () => {
    const parsed = parseArgs(["create", "--contract-id=C123", "--amount", "500", "--dry-run", "--json"]);
    expect(parsed.command).toBe("create");
    expect(parsed.values).toEqual({ "contract-id": "C123", amount: "500" });
    expect(parsed.flags).toEqual(new Set(["dry-run", "json"]));
  });

  it("parses --units on create and top-up", () => {
    const create = parseArgs(["create", "--contract-id=C123", "--amount", "1.5", "--units", "token"]);
    expect(create.command).toBe("create");
    expect(create.values).toEqual({ "contract-id": "C123", amount: "1.5", units: "token" });

    const topUp = parseArgs(["top-up", "--contract-id=C123", "--escrow-id", "7", "--amount=2.25", "--units=token"]);
    expect(topUp.command).toBe("top-up");
    expect(topUp.values).toEqual({ "contract-id": "C123", "escrow-id": "7", amount: "2.25", units: "token" });
  });

  it("defaults --units to base and rejects unknown unit modes", () => {
    expect(parseUnitsOption(undefined)).toBe("base");
    expect(parseUnitsOption("base")).toBe("base");
    expect(parseUnitsOption("token")).toBe("token");
    expect(() => parseUnitsOption("stroops")).toThrow(/Invalid --units/);
  });

  it("rejects secrets in argv", () => {
    expect(() => parseArgs(["release", "--secret-key", "SABC"])).toThrow(/cannot be supplied/);
    expect(() => parseArgs(["release", "--signer-secret=SABC"])).toThrow(/cannot be supplied/);
    expect(() => parseArgs(["release", "--signer-file", `S${"A".repeat(55)}`])).toThrow(/Secret keys cannot/);
    expect(() => parseArgs(["release", "--private-key", `S${"A".repeat(55)}`])).toThrow(/Unknown option/);
  });

  it("rejects missing values and unexpected positional arguments", () => {
    expect(() => parseArgs(["show", "--escrow-id"])).toThrow(/requires a value/);
    expect(() => parseArgs(["show", "123"])).toThrow(/Unexpected argument/);
  });

  it("parses the check-solvency command with a token list", () => {
    const parsed = parseArgs(["check-solvency", "--contract-id=C123", "--tokens", "CTOK1,CTOK2", "--from-ledger", "42"]);
    expect(parsed.command).toBe("check-solvency");
    expect(parsed.values).toEqual({ "contract-id": "C123", tokens: "CTOK1,CTOK2", "from-ledger": "42" });
  });

  it("resolves --format text|json|prometheus and treats --json as an alias for json", () => {
    expect(parseOutputFormat(parseArgs(["check-solvency", "--tokens", "CTOK1"]))).toBe("text");
    expect(parseOutputFormat(parseArgs(["check-solvency", "--tokens", "CTOK1", "--json"]))).toBe("json");
    expect(parseOutputFormat(parseArgs(["check-solvency", "--tokens", "CTOK1", "--format", "json"]))).toBe("json");
    expect(parseOutputFormat(parseArgs(["check-solvency", "--tokens", "CTOK1", "--json", "--format=json"]))).toBe("json");
    expect(parseOutputFormat(parseArgs(["check-solvency", "--tokens", "CTOK1", "--format=prometheus"]))).toBe("prometheus");
    expect(() => parseOutputFormat(parseArgs(["check-solvency", "--format", "yaml"]))).toThrow(/Invalid --format/);
    expect(() => parseOutputFormat(parseArgs(["check-solvency", "--json", "--format", "prometheus"]))).toThrow(/Cannot combine --json/);
  });

  it("parses info, which needs no signer options", () => {
    const parsed = parseArgs(["info", "--contract-id=C123", "--json"]);
    expect(parsed.command).toBe("info");
    expect(parsed.values).toEqual({ "contract-id": "C123" });
    expect(parsed.flags).toEqual(new Set(["json"]));
  });

  it("parses --version as a flag with no command and no contract id", () => {
    const parsed = parseArgs(["--version"]);
    expect(parsed.command).toBeUndefined();
    expect(parsed.flags.has("version")).toBe(true);
    expect(() => parseArgs(["--version=1"])).toThrow(/does not take a value/);
  });
});

describe("CLI decimal amount parsing and formatting (#553)", () => {
  it("parses raw integers in base units by default", async () => {
    await expect(parseCliAmount("15000000", { units: "base", token: tokenXlm })).resolves.toBe(15_000_000n);
    await expect(parseCliAmount("0", { units: "base" })).resolves.toBe(0n);
  });

  it("rejects decimal amounts when --units base is in effect and hints --units token", async () => {
    await expect(parseCliAmount("1.5", { units: "base", token: tokenXlm })).rejects.toThrow(/--units token/);
    await expect(parseCliAmount(".25", { units: "base", token: tokenXlm })).rejects.toThrow(/--units token/);
  });

  it("parses decimal amounts with --units token using getTokenInfo decimals", async () => {
    await expect(
      parseCliAmount("1.5", { units: "token", token: tokenXlm, tokenInfoSource: mockSource }),
    ).resolves.toBe(15_000_000n);
    await expect(
      parseCliAmount("12.345678", { units: "token", token: tokenUsdc, tokenInfoSource: mockSource }),
    ).resolves.toBe(12_345_678n);
  });

  it("rejects amounts that would be rounded under --units token", async () => {
    await expect(
      parseCliAmount("1.12345678", { units: "token", token: tokenXlm, tokenInfoSource: mockSource }),
    ).rejects.toBeInstanceOf(AmountError);
    await expect(
      parseCliAmount("1.1234567", { units: "token", token: tokenUsdc, tokenInfoSource: mockSource }),
    ).rejects.toThrow(/would be rounded/);
  });

  it("falls back to base units with a warning when token metadata cannot be read", async () => {
    const warnings: string[] = [];
    const parsed = await parseCliAmount("5000", {
      units: "token",
      token: tokenNonSac,
      tokenInfoSource: mockSource,
      warn: (msg) => warnings.push(msg),
    });
    expect(parsed).toBe(5000n);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/falling back to base units/);

    const decimalWarnings: string[] = [];
    await expect(
      parseCliAmount("1.5", {
        units: "token",
        token: tokenNonSac,
        tokenInfoSource: mockSource,
        warn: (msg) => decimalWarnings.push(msg),
      }),
    ).rejects.toThrow(/--units base/);
    expect(decimalWarnings).toHaveLength(1);
  });

  it("formats amounts as '<formatted> <symbol> (<base> base units)' and falls back cleanly", async () => {
    await expect(formatCliAmount(15_000_000n, tokenXlm, { tokenInfoSource: mockSource })).resolves.toBe(
      "1.5 XLM (15000000 base units)",
    );

    const warnings: string[] = [];
    await expect(
      formatCliAmount(42_000n, tokenNonSac, {
        tokenInfoSource: mockSource,
        warn: (msg) => warnings.push(msg),
      }),
    ).resolves.toBe("42000 base units");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/falling back to base units/);
  });

  it("formats show text output with human-readable token amounts", async () => {
    const escrow: EscrowData = {
      accepted_at: undefined,
      amount: 15_000_000n,
      attester: undefined,
      condition_ref: "order-42",
      fee_bps: undefined,
      fee_recipient: undefined,
      notify_payee: false,
      payee: "GPAYEE",
      payees: [{ payee: "GPAYEE", basis_points: 10_000 }],
      payer: "GPAYER",
      refund_after: undefined,
      refund_to: "GPAYER",
      release_not_before: undefined,
      releasers: ["GRELEASER"],
      requires_acceptance: false,
      spender: undefined,
      status: { tag: "Funded", values: undefined },
      threshold: 1,
      token: tokenXlm,
    };
    const text = await formatShowText(escrow, { tokenInfoSource: mockSource });
    expect(text).toContain("status: Funded");
    expect(text).toContain("amount: 1.5 XLM (15000000 base units)");
  });

  it("formats check-solvency text output with formatted amounts and shortfalls", async () => {
    const report: CheckSolvencyResult = {
      contractId,
      solvent: false,
      tokens: [
        { token: tokenXlm, balance: 25_000_000n, liabilities: 15_000_000n, solvent: true, source: "on-chain" },
        { token: tokenUsdc, balance: 1_000_000n, liabilities: 2_500_000n, solvent: false, source: "on-chain" },
      ],
      shortfalls: [{ token: tokenUsdc, shortfall: 1_500_000n }],
    };
    const text = await formatSolvencyText(report, { tokenInfoSource: mockSource });
    expect(text).toContain(`contract: ${contractId}`);
    expect(text).toContain("solvent: no");
    expect(text).toContain("balance=2.5 XLM (25000000 base units), liabilities=1.5 XLM (15000000 base units)");
    expect(text).toContain("balance=1 USDC (1000000 base units), liabilities=2.5 USDC (2500000 base units)");
    expect(text).toContain(`shortfall ${tokenUsdc}: 1.5 USDC (1500000 base units)`);
  });
});
