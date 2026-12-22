import { describe, expect, it } from "vitest";
import { parseArgs, parseOutputFormat } from "../src/cli-args.js";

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
