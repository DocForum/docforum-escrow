import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli-args.js";
import { contractErrorNameOf, describeLifecycleError, parsePositiveAmount } from "../src/cli-errors.js";

describe("CLI argument parsing", () => {
  it("parses a command, valued options, and boolean flags", () => {
    const parsed = parseArgs(["create", "--contract-id=C123", "--amount", "500", "--dry-run", "--json"]);
    expect(parsed.command).toBe("create");
    expect(parsed.values).toEqual({ "contract-id": "C123", amount: "500" });
    expect(parsed.flags).toEqual(new Set(["dry-run", "json"]));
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

  it("parses accept and cancel with an escrow id and the shared signer and safety options", () => {
    const accept = parseArgs(["accept", "--contract-id=C123", "--escrow-id", "7", "--signer-env", "PAYEE_KEY", "--yes"]);
    expect(accept.command).toBe("accept");
    expect(accept.values).toEqual({ "contract-id": "C123", "escrow-id": "7", "signer-env": "PAYEE_KEY" });
    expect(accept.flags).toEqual(new Set(["yes"]));
    const cancel = parseArgs(["cancel", "--escrow-id=9", "--signer-file", "payer.key", "--dry-run", "--json"]);
    expect(cancel.command).toBe("cancel");
    expect(cancel.values).toEqual({ "escrow-id": "9", "signer-file": "payer.key" });
    expect(cancel.flags).toEqual(new Set(["dry-run", "json"]));
  });

  it("parses top-up with an escrow id and an amount, and still refuses secrets", () => {
    const parsed = parseArgs(["top-up", "--escrow-id", "3", "--amount", "250", "--dry-run"]);
    expect(parsed.command).toBe("top-up");
    expect(parsed.values).toEqual({ "escrow-id": "3", amount: "250" });
    expect(parsed.flags).toEqual(new Set(["dry-run"]));
    expect(() => parseArgs(["top-up", "--escrow-id", "3", "--amount"])).toThrow(/requires a value/);
    expect(() => parseArgs(["accept", "--secret-key", "SABC"])).toThrow(/cannot be supplied/);
    expect(() => parseArgs(["cancel", "--signer-file", `S${"A".repeat(55)}`])).toThrow(/Secret keys cannot/);
  });
});

describe("top-up amount parsing", () => {
  it("accepts positive whole numbers", () => {
    expect(parsePositiveAmount("1")).toBe(1n);
    expect(parsePositiveAmount("123456789012345678901234567890")).toBe(123456789012345678901234567890n);
  });

  it("rejects zero, negatives, decimals and junk", () => {
    for (const bad of ["0", "-5", "1.5", "abc", "1e3", " 5"]) {
      expect(() => parsePositiveAmount(bad)).toThrow(/Invalid --amount/);
    }
    expect(parsePositiveAmount("007")).toBe(7n);
  });
});

describe("lifecycle command error messages", () => {
  const contractError = (code: number) => new Error(`HostError: Error(Contract, #${code})`);

  it("maps contract error codes to the named errors", () => {
    expect(contractErrorNameOf(contractError(20))).toBe("AlreadyAccepted");
    expect(contractErrorNameOf(contractError(19))).toBe("AcceptanceNotConfigured");
    expect(contractErrorNameOf(contractError(4))).toBe("NotFunded");
    expect(contractErrorNameOf(contractError(38))).toBe("Paused");
    expect(contractErrorNameOf(contractError(3))).toBe("Unauthorized");
  });

  it("also recognises errors reported by name", () => {
    expect(contractErrorNameOf(new Error("NotFunded"))).toBe("NotFunded");
    expect(contractErrorNameOf({ message: "AlreadyAccepted" })).toBe("AlreadyAccepted");
  });

  it("explains each documented error for the command that hit it", () => {
    expect(describeLifecycleError("accept", contractError(20))).toMatch(/already accepted/i);
    expect(describeLifecycleError("cancel", contractError(20))).toMatch(/can no longer cancel/i);
    expect(describeLifecycleError("accept", contractError(19))).toMatch(/without an acceptance gate/i);
    expect(describeLifecycleError("cancel", contractError(4))).toMatch(/not in the Funded state/i);
    expect(describeLifecycleError("top-up", contractError(38))).toMatch(/deposit path and is blocked while paused/i);
  });

  it("names the right signer for a wrong-signer failure", () => {
    expect(describeLifecycleError("accept", contractError(3))).toMatch(/payee/);
    expect(describeLifecycleError("cancel", contractError(3))).toMatch(/payer/);
    expect(describeLifecycleError("top-up", contractError(3))).toMatch(/payer/);
  });

  it("passes unknown failures through unchanged", () => {
    expect(describeLifecycleError("accept", new Error("connection refused"))).toBe("connection refused");
  });
});
