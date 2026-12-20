import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli-args.js";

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

  it("parses accept, cancel and top-up with dry-run and confirmation flags", () => {
    expect(parseArgs(["accept", "--escrow-id", "7", "--dry-run", "--yes"])).toMatchObject({
      command: "accept",
      values: { "escrow-id": "7" },
      flags: new Set(["dry-run", "yes"]),
    });
    expect(parseArgs(["cancel", "--escrow-id=8"])).toMatchObject({
      command: "cancel",
      values: { "escrow-id": "8" },
    });
    expect(parseArgs(["top-up", "--escrow-id", "9", "--amount", "500", "--json"])).toMatchObject({
      command: "top-up",
      values: { "escrow-id": "9", amount: "500" },
      flags: new Set(["json"]),
    });
  });
});
