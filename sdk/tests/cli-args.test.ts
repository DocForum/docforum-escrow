import { describe, expect, it } from "vitest";
import { parseArgs, resolveNetworkConfig } from "../src/cli-args.js";
import { knownNetworkConfig, type DeploymentsDocument } from "../src/deployments.js";
import { MAINNET_NETWORK_PASSPHRASE, networks } from "../src/networks.js";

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

  it("parses --network option", () => {
    const parsed = parseArgs(["status", "--network", "testnet", "--escrow-id", "0"]);
    expect(parsed.values).toEqual({ network: "testnet", "escrow-id": "0" });
  });
});

describe("CLI network preset resolution", () => {
  it("resolves --network testnet from the bundled deployment record", () => {
    const expected = knownNetworkConfig("testnet");
    const resolved = resolveNetworkConfig(parseArgs(["status", "--network", "testnet", "--escrow-id", "0"]), {});
    expect(resolved).toEqual({
      network: "testnet",
      contractId: expected.contractId,
      contractIdSource: "record",
      rpcUrl: expected.rpcUrl,
      networkPassphrase: expected.networkPassphrase,
    });
  });

  it("lets explicit flags override individual --network testnet values", () => {
    const expected = knownNetworkConfig("testnet");
    const resolved = resolveNetworkConfig(
      parseArgs([
        "status",
        "--network",
        "testnet",
        "--contract-id",
        "COVERRIDE",
        "--rpc-url",
        "https://custom-rpc.example.org",
        "--network-passphrase",
        "Custom Passphrase",
      ]),
      {},
    );
    expect(resolved).toEqual({
      network: "testnet",
      contractId: "COVERRIDE",
      contractIdSource: "flag",
      rpcUrl: "https://custom-rpc.example.org",
      networkPassphrase: "Custom Passphrase",
    });

    const partialOverride = resolveNetworkConfig(
      parseArgs(["status", "--network", "testnet", "--rpc-url", "https://custom-rpc.example.org"]),
      {},
    );
    expect(partialOverride.contractId).toBe(expected.contractId);
    expect(partialOverride.contractIdSource).toBe("record");
    expect(partialOverride.rpcUrl).toBe("https://custom-rpc.example.org");
    expect(partialOverride.networkPassphrase).toBe(expected.networkPassphrase);
  });

  it("picks the latest verified deployment when multiple records exist", () => {
    const docs: DeploymentsDocument = {
      version: 1,
      deployments: [
        {
          network: "testnet",
          networkPassphrase: networks.testnet.networkPassphrase,
          rpcUrl: "https://old-rpc.example.org",
          contractId: `C${"A".repeat(55)}`,
          wasmHash: "0".repeat(64),
          gitSha: "a".repeat(40),
          deployedAt: "2026-01-01T00:00:00Z",
          uploadTxHash: null,
          deployTxHash: "1".repeat(64),
          allowedTokens: [],
          verification: [{ case: "release", result: "Passed", escrowId: 0, txHash: "2".repeat(64), expected: "Released" }],
        },
        {
          network: "testnet",
          networkPassphrase: networks.testnet.networkPassphrase,
          rpcUrl: "https://new-rpc.example.org",
          contractId: `C${"B".repeat(55)}`,
          wasmHash: "0".repeat(64),
          gitSha: "b".repeat(40),
          deployedAt: "2026-02-01T00:00:00Z",
          uploadTxHash: null,
          deployTxHash: "3".repeat(64),
          allowedTokens: [],
          verification: [{ case: "release", result: "Passed", escrowId: 0, txHash: "4".repeat(64), expected: "Released" }],
        },
      ],
    };
    const resolved = resolveNetworkConfig(parseArgs(["status", "--network", "testnet"]), {}, docs);
    expect(resolved.contractId).toBe(`C${"B".repeat(55)}`);
    expect(resolved.contractIdSource).toBe("record");
    expect(resolved.rpcUrl).toBe("https://new-rpc.example.org");
  });

  it("resolves --network local from DOCFORUM_LOCAL_* env vars with flag overrides", () => {
    const env = {
      DOCFORUM_LOCAL_CONTRACT_ID: "CLOCAL123",
      DOCFORUM_LOCAL_RPC_URL: "http://quickstart:8000/rpc",
      DOCFORUM_LOCAL_NETWORK_PASSPHRASE: "Standalone Network ; February 2017",
    };
    const resolved = resolveNetworkConfig(parseArgs(["status", "--network", "local"]), env);
    expect(resolved).toEqual({
      network: "local",
      contractId: "CLOCAL123",
      contractIdSource: "env",
      rpcUrl: "http://quickstart:8000/rpc",
      networkPassphrase: "Standalone Network ; February 2017",
    });

    const overridden = resolveNetworkConfig(
      parseArgs(["status", "--network", "local", "--contract-id", "CFLAG123", "--rpc-url", "http://127.0.0.1:8000/rpc"]),
      env,
    );
    expect(overridden).toEqual({
      network: "local",
      contractId: "CFLAG123",
      contractIdSource: "flag",
      rpcUrl: "http://127.0.0.1:8000/rpc",
      networkPassphrase: "Standalone Network ; February 2017",
    });
  });

  it("falls back to networks.local defaults when local env RPC/passphrase are unset, and requires a contract id", () => {
    const resolved = resolveNetworkConfig(
      parseArgs(["status", "--network", "local", "--contract-id", "CFLAG123"]),
      {},
    );
    expect(resolved).toEqual({
      network: "local",
      contractId: "CFLAG123",
      contractIdSource: "flag",
      rpcUrl: networks.local.rpcUrl,
      networkPassphrase: networks.local.networkPassphrase,
    });

    expect(() => resolveNetworkConfig(parseArgs(["status", "--network", "local"]), {})).toThrow(
      /DOCFORUM_LOCAL_CONTRACT_ID/,
    );
  });

  it("keeps the mainnet guard for --network mainnet and has no mainnet record", () => {
    expect(() => resolveNetworkConfig(parseArgs(["status", "--network", "mainnet"]), {})).toThrow(
      /--allow-mainnet/,
    );
    expect(() =>
      resolveNetworkConfig(parseArgs(["status", "--network", "mainnet", "--allow-mainnet"]), {}),
    ).toThrow(/No mainnet deployment record/);

    const allowed = resolveNetworkConfig(
      parseArgs(["status", "--network", "mainnet", "--allow-mainnet", "--contract-id", "CMAINNET"]),
      {},
    );
    expect(allowed.contractId).toBe("CMAINNET");
    expect(allowed.contractIdSource).toBe("flag");
    expect(allowed.networkPassphrase).toBe(MAINNET_NETWORK_PASSPHRASE);
  });

  it("lists valid networks when given an unknown --network name", () => {
    expect(() => resolveNetworkConfig(parseArgs(["status", "--network", "devnet"]), {})).toThrow(
      /Unknown network "devnet".*testnet.*futurenet.*local/,
    );
  });

  it("preserves default behavior when --network is omitted", () => {
    const resolved = resolveNetworkConfig(parseArgs(["status", "--contract-id", "C123"]), {});
    expect(resolved).toEqual({
      contractId: "C123",
      contractIdSource: "flag",
      rpcUrl: networks.testnet.rpcUrl,
      networkPassphrase: networks.testnet.networkPassphrase,
    });
  });
});
