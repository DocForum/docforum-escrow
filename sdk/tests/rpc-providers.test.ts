import { describe, expect, it } from "vitest";
import { RpcProviderPool, type EscrowInstrumentationEvent, type EscrowTracer, type RpcProviderConfig } from "../src/index.js";

function fakeProviders(
  ledgers: Record<string, number>,
  failures: Set<string> = new Set(),
  readFailures: Set<string> = new Set(),
) {
  return (config: RpcProviderConfig) => ({
    getLatestLedger: async () => {
      if (failures.has(config.url)) throw new Error(`${config.url} unavailable`);
      return { sequence: ledgers[config.url]! };
    },
    getNetwork: async () => ({ passphrase: "testnet" }),
    read: async () => {
      if (readFailures.has(config.url)) throw new Error(`${config.url} read failed`);
      return config.url;
    },
  } as never);
}

const configs = [
  { url: "https://preferred.example", priority: 0 },
  { url: "https://backup.example", priority: 10 },
] as const;

describe("RpcProviderPool", () => {
  it("prefers the highest-priority provider that is fresh", async () => {
    const pool = new RpcProviderPool(configs, {
      networkPassphrase: "testnet",
      rpcFactory: fakeProviders({ "https://preferred.example": 100, "https://backup.example": 100 }),
    });
    expect((await pool.select()).url).toBe("https://preferred.example");
  });

  it("skips a provider that is too far behind the freshest ledger", async () => {
    const pool = new RpcProviderPool(configs, {
      networkPassphrase: "testnet",
      rpcFactory: fakeProviders({ "https://preferred.example": 90, "https://backup.example": 100 }),
    });
    expect((await pool.select()).url).toBe("https://backup.example");
  });

  it("fails over an idempotent read after the preferred provider errors", async () => {
    const pool = new RpcProviderPool(configs, {
      networkPassphrase: "testnet",
      rpcFactory: fakeProviders({ "https://preferred.example": 100, "https://backup.example": 100 }, new Set(["https://preferred.example"])),
    });
    const attempted: string[] = [];
    const result = await pool.withReadFailover(async (rpc) => {
      const value = await rpc.getLatestLedger();
      attempted.push(String(value.sequence));
      return value.sequence;
    });
    expect(result).toBe(100);
    expect(attempted).toEqual(["100"]);
  });

  it("rejects a provider reporting another network", async () => {
    const pool = new RpcProviderPool(configs, {
      networkPassphrase: "testnet",
      rpcFactory: (config) => ({
        getLatestLedger: async () => ({ sequence: 100 }),
        getNetwork: async () => ({ passphrase: "mainnet" }),
      } as never),
    });
    await expect(pool.select()).rejects.toThrow(/different network passphrases/);
  });

  it("emits sanitized health events only on the first observation and flips", async () => {
    const events: EscrowInstrumentationEvent[] = [];
    let preferredHealthy = false;
    const pool = new RpcProviderPool(
      [
        { url: "https://preferred.example/rpc?api_key=secret", priority: 0 },
        { url: "https://backup.example/rpc?api_key=other", priority: 10 },
      ],
      {
        networkPassphrase: "testnet",
        instrumentation: { onEvent: (event) => events.push(event) },
        rpcFactory: (config) => ({
          getLatestLedger: async () => {
            if (config.url.startsWith("https://preferred") && !preferredHealthy) throw new Error("down");
            return { sequence: config.url.startsWith("https://preferred") ? 95 : 100 };
          },
          getNetwork: async () => ({ passphrase: "testnet" }),
        } as never),
      },
    );

    await pool.select();
    await pool.select();
    preferredHealthy = true;
    await pool.select();

    expect(events.map((event) => event.name)).toEqual(["rpc.health", "rpc.health", "rpc.health"]);
    const unhealthy = events.find((event) => event.attributes["rpc.healthy"] === false)!;
    expect(unhealthy.attributes["rpc.endpoint.url"]).toBe("https://preferred.example/rpc");
    expect(unhealthy.attributes["error.type"]).toBe("Error");
  });

  it("emits a failover event with sanitized endpoints and tracer visibility", async () => {
    const events: EscrowInstrumentationEvent[] = [];
    const spans: string[] = [];
    const tracer: EscrowTracer = {
      startSpan(name) {
        spans.push(name);
        return { setAttribute() {}, setStatus() {}, recordException() {}, end() {} };
      },
    };
    const pool = new RpcProviderPool(
      [
        { url: "https://preferred.example/rpc?api_key=secret", priority: 0 },
        { url: "https://backup.example/rpc?api_key=other", priority: 10 },
      ],
      {
        networkPassphrase: "testnet",
        instrumentation: { onEvent: (event) => events.push(event), tracer },
        rpcFactory: (config) => ({
          getLatestLedger: async () => ({ sequence: 100 }),
          getNetwork: async () => ({ passphrase: "testnet" }),
          read: async () => {
            if (config.url.startsWith("https://preferred")) throw new Error("read failed");
            return "backup";
          },
        } as never),
      },
    );

    const result = await pool.withReadFailover(async (rpc) => (rpc as never as { read(): Promise<string> }).read());

    expect(result).toBe("backup");
    const failover = events.find((event) => event.name === "rpc.failover")!;
    expect(failover.attributes["rpc.endpoint.url"]).toBe("https://preferred.example/rpc");
    expect(failover.attributes["rpc.failover.to"]).toBe("https://backup.example/rpc");
    expect(failover.attributes["error.type"]).toBe("Error");
    expect(spans).toContain("escrow.rpc.failover");
  });
});
