import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { run } from "../src/cli.js";

const TEST_SECRET = Keypair.random().secret();

describe("cli run()", () => {
  it("refuses mainnet without --allow-mainnet", async () => {
    await expect(
      run({
        argv: ["status", "--contract-id", "C123", "--escrow-id", "1", "--rpc-url", "https://soroban.stellar.org"],
      }),
    ).rejects.toThrow(/Mainnet is disabled/);
  });

  it("requires --yes in non-TTY mode for mutating commands", async () => {
    await expect(
      run({
        argv: ["release", "--contract-id", "C123", "--escrow-id", "1"],
        stdin: { isTTY: false } as unknown as NodeJS.ReadStream,
        env: { DOCFORUM_SECRET_KEY: TEST_SECRET },
      }),
    ).rejects.toThrow(/Confirmation required/);
  });

  it("never calls signAndSend in --dry-run mode", async () => {
    const signAndSend = vi.fn();
    const createClient = vi.fn().mockReturnValue({
      release: vi.fn().mockResolvedValue({
        result: { unwrap: () => undefined },
        signAndSend,
      }),
    });
    const logs: unknown[] = [];

    await run({
      argv: ["release", "--contract-id", "C123", "--escrow-id", "7", "--dry-run", "--json"],
      env: { DOCFORUM_SECRET_KEY: TEST_SECRET },
      createClient: createClient as never,
      log: (v) => logs.push(v),
    });

    expect(signAndSend).not.toHaveBeenCalled();
    expect(JSON.parse(String(logs[0]))).toEqual({ simulated: true, escrowId: "7" });
  });

  it("rejects conflicting --signer-file and --signer-env", async () => {
    await expect(
      run({
        argv: [
          "release",
          "--contract-id",
          "C123",
          "--escrow-id",
          "1",
          "--yes",
          "--signer-file",
          "/tmp/key",
          "--signer-env",
          "MY_KEY",
        ],
      }),
    ).rejects.toThrow(/Use only one signer source/);
  });

  it("sets exit code 1 when check-solvency detects a shortfall", async () => {
    const setExitCode = vi.fn();
    const logs: unknown[] = [];
    const checkSolvencyFn = vi.fn().mockResolvedValue({
      contractId: "C123",
      solvent: false,
      tokens: [{ token: "CTOK", balance: "50", liabilities: "100", solvent: false, source: "events" }],
      shortfalls: [{ token: "CTOK", shortfall: "50" }],
    });

    await run({
      argv: ["check-solvency", "--contract-id", "C123", "--tokens", "CTOK", "--json"],
      createClient: vi.fn() as never,
      checkSolvencyFn: checkSolvencyFn as never,
      setExitCode,
      log: (v) => logs.push(v),
    });

    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(JSON.parse(String(logs[0])).solvent).toBe(false);
  });

  it("throws on unknown command", async () => {
    await expect(
      run({
        argv: ["bogus", "--contract-id", "C123"],
        createClient: vi.fn() as never,
      }),
    ).rejects.toThrow(/Unknown command: bogus/);
  });
});
