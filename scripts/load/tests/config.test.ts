import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULTS, assertLocalRpc, parseConfig } from "../src/config.js";

const REQUIRED_ARGS = [
  "--contract-id",
  "CEXAMPLECONTRACT0000000000000000000000000000000000000000",
  "--token",
  "CEXAMPLETOKEN0000000000000000000000000000000000000000000",
];

describe("assertLocalRpc (loopback-only guard)", () => {
  it("allows loopback hosts over http", () => {
    assert.doesNotThrow(() => assertLocalRpc("http://127.0.0.1:8000/soroban/rpc"));
    assert.doesNotThrow(() => assertLocalRpc("http://localhost:8000/soroban/rpc"));
    assert.doesNotThrow(() => assertLocalRpc("http://[::1]:8000/soroban/rpc"));
  });

  it("refuses public hosts", () => {
    assert.throws(
      () => assertLocalRpc("https://soroban-testnet.stellar.org"),
      /Refusing to run against/,
    );
    assert.throws(
      () => assertLocalRpc("https://mainnet.sorobanrpc.com"),
      /Refusing to run against/,
    );
  });

  it("refuses loopback lookalike domains", () => {
    assert.throws(
      () => assertLocalRpc("http://localhost.evil.example:8000/soroban/rpc"),
      /Refusing to run against/,
    );
    assert.throws(
      () => assertLocalRpc("http://127.0.0.1.evil.example:8000/soroban/rpc"),
      /Refusing to run against/,
    );
  });

  it("refuses userinfo tricks targeting a remote host", () => {
    assert.throws(
      () => assertLocalRpc("http://127.0.0.1@evil.example/soroban/rpc"),
      /Refusing to run against/,
    );
    assert.throws(
      () => assertLocalRpc("http://localhost@evil.example/soroban/rpc"),
      /Refusing to run against/,
    );
  });

  it("refuses invalid URLs", () => {
    assert.throws(() => assertLocalRpc("not-a-url"), /not a valid URL/);
  });

  it("refuses non-http schemes even on loopback hosts", () => {
    assert.throws(() => assertLocalRpc("ftp://localhost:8000/soroban/rpc"));
    assert.throws(() => assertLocalRpc("ws://127.0.0.1:8000/soroban/rpc"));
    assert.throws(() => assertLocalRpc("file://localhost/etc/passwd"));
  });

  it("still allows https on loopback hosts", () => {
    assert.doesNotThrow(() => assertLocalRpc("https://127.0.0.1:8000/soroban/rpc"));
    assert.doesNotThrow(() => assertLocalRpc("https://localhost:8000/soroban/rpc"));
    assert.doesNotThrow(() => assertLocalRpc("https://[::1]:8000/soroban/rpc"));
  });
});

describe("parseConfig", () => {
  it("applies defaults when only required flags are provided", () => {
    const config = parseConfig(REQUIRED_ARGS, {});
    assert.deepEqual(config, {
      contractId: "CEXAMPLECONTRACT0000000000000000000000000000000000000000",
      token: "CEXAMPLETOKEN0000000000000000000000000000000000000000000",
      rpcUrl: DEFAULTS.rpcUrl,
      networkPassphrase: DEFAULTS.networkPassphrase,
      friendbotUrl: DEFAULTS.friendbotUrl,
      escrows: DEFAULTS.escrows,
      channels: DEFAULTS.channels,
      payees: DEFAULTS.payees,
      amount: DEFAULTS.amount,
      refundShare: DEFAULTS.refundShare,
      maxFailures: DEFAULTS.maxFailures,
      verifyConcurrency: DEFAULTS.verifyConcurrency,
      outDir: DEFAULTS.outDir,
    });
  });

  it("accepts environment variable overrides and lets CLI flags take precedence", () => {
    const env: NodeJS.ProcessEnv = {
      CONTRACT_ID: "CENVCONTRACT",
      TOKEN_ID: "CENVTOKEN",
      RPC_URL: "http://127.0.0.1:9000/soroban/rpc",
      NETWORK_PASSPHRASE: "Local Env Network",
      FRIENDBOT_URL: "http://127.0.0.1:9000/friendbot",
      OUT_DIR: "/tmp/env-out",
    };

    const fromEnv = parseConfig([], env);
    assert.equal(fromEnv.contractId, "CENVCONTRACT");
    assert.equal(fromEnv.token, "CENVTOKEN");
    assert.equal(fromEnv.rpcUrl, "http://127.0.0.1:9000/soroban/rpc");
    assert.equal(fromEnv.networkPassphrase, "Local Env Network");
    assert.equal(fromEnv.friendbotUrl, "http://127.0.0.1:9000/friendbot");
    assert.equal(fromEnv.outDir, "/tmp/env-out");

    const fromCli = parseConfig(
      [
        "--contract-id=CCLICONTRACT",
        "--token",
        "CCLITOKEN",
        "--rpc-url=http://[::1]:8001/soroban/rpc",
        "--network-passphrase",
        "CLI Network",
        "--friendbot-url=http://[::1]:8001/friendbot",
        "--escrows",
        "50",
        "--channels=4",
        "--payees",
        "2",
        "--amount=2500",
        "--refund-share",
        "0.25",
        "--max-failures=3",
        "--verify-concurrency",
        "5",
        "--out-dir=/tmp/cli-out",
      ],
      env,
    );
    assert.deepEqual(fromCli, {
      contractId: "CCLICONTRACT",
      token: "CCLITOKEN",
      rpcUrl: "http://[::1]:8001/soroban/rpc",
      networkPassphrase: "CLI Network",
      friendbotUrl: "http://[::1]:8001/friendbot",
      escrows: 50,
      channels: 4,
      payees: 2,
      amount: 2_500n,
      refundShare: 0.25,
      maxFailures: 3,
      verifyConcurrency: 5,
      outDir: "/tmp/cli-out",
    });
  });

  it("rejects missing required flags and malformed CLI syntax", () => {
    assert.throws(() => parseConfig([], {}), /--contract-id/);
    assert.throws(() => parseConfig(["--contract-id", "C123"], {}), /--token/);
    assert.throws(() => parseConfig(["positional"], {}), /Unexpected argument/);
    assert.throws(() => parseConfig(["--contract-id"], {}), /Missing value/);
    assert.throws(
      () => parseConfig(["--contract-id", "--token", "C123"], {}),
      /Missing value/,
    );
  });

  it("rejects invalid numeric and URL values", () => {
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--rpc-url", "https://soroban-testnet.stellar.org"], {}),
      /Refusing to run against/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--amount", "0"], {}),
      /--amount must be a positive integer/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--amount", "-5"], {}),
      /--amount must be a positive integer/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--amount", "1.5"], {}),
      /--amount must be a positive integer/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--refund-share", "1.5"], {}),
      /--refund-share must be between 0 and 1/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--refund-share", "-0.1"], {}),
      /--refund-share must be between 0 and 1/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--refund-share", "abc"], {}),
      /--refund-share must be between 0 and 1/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--escrows", "0"], {}),
      /--escrows must be between 1 and 100000/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--channels", "501"], {}),
      /--channels must be between 1 and 500/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--payees", "abc"], {}),
      /--payees must be a non-negative integer/,
    );
    assert.throws(
      () => parseConfig([...REQUIRED_ARGS, "--verify-concurrency", "201"], {}),
      /--verify-concurrency must be between 1 and 200/,
    );
  });
});
