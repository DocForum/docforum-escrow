import { Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import { isInstrumentationEnabled, type InstrumentationOptions, type RpcInstrumentationEvent } from "./instrumentation.js";

/** A configured Soroban RPC endpoint. Lower priorities are preferred. */
export interface RpcProviderConfig {
  url: string;
  priority?: number;
  /** Maximum number of ledgers this endpoint may trail the freshest endpoint. */
  maxLedgerLag?: number;
  /** Health-check timeout in milliseconds. Defaults to 5 seconds. */
  timeoutMs?: number;
}

/** Health-check result for one configured Soroban RPC endpoint. */
export interface RpcProviderHealth {
  url: string;
  priority: number;
  latestLedger: number;
  healthy: boolean;
  error?: unknown;
}

/** Creates an RPC server for a provider, with the client's HTTP policy applied. */
export type RpcProviderFactory = (config: RpcProviderConfig, allowHttp: boolean) => RpcServer;

interface Provider {
  config: Required<Pick<RpcProviderConfig, "url" | "priority" | "maxLedgerLag" | "timeoutMs">>;
  rpc: RpcServer;
  lastHealthy?: boolean;
}

function safeEndpoint(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return url.split(/[?#]/, 1)[0]!;
  }
}

/**
 * Copy of `error` that is safe to hand to an instrumentation backend: RPC
 * client errors can quote the configured URL, whose query string may carry an
 * API key. Only the message is kept; the stack repeats it, so it is dropped.
 */
function safeError(error: unknown, urls: readonly string[]): Error {
  let message = error instanceof Error ? error.message : String(error);
  for (const url of urls) {
    message = message.split(url).join(safeEndpoint(url));
    let query = "";
    try { query = new URL(url).search; } catch { query = url.includes("?") ? url.slice(url.indexOf("?")) : ""; }
    if (query.length > 1) message = message.split(query).join("").split(query.slice(1)).join("[redacted]");
  }
  const safe = new Error(message);
  safe.name = errorClass(error);
  safe.stack = `${safe.name}: ${message}`;
  return safe;
}

function errorClass(error: unknown): string {
  const name = error instanceof Error ? error.constructor?.name || error.name : "Error";
  return /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(name) ? name : "Error";
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`RPC health check timed out for ${safeEndpoint(url)}.`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

/**
 * Selects usable Soroban RPC endpoints without submitting a write during a
 * health check. Writes must check a submitted hash before resubmission.
 */
export class RpcProviderPool {
  private readonly providers: readonly Provider[];
  private readonly networkPassphrase?: string;

  constructor(
    configs: readonly RpcProviderConfig[],
    options: {
      networkPassphrase?: string;
      allowHttp?: boolean;
      rpcFactory?: RpcProviderFactory;
      instrumentation?: InstrumentationOptions;
    } = {},
  ) {
    if (configs.length === 0) throw new RangeError("At least one RPC provider is required.");
    this.networkPassphrase = options.networkPassphrase;
    this.instrumentation = options.instrumentation;
    this.providers = configs
      .map((config) => ({
        config: {
          url: config.url,
          priority: config.priority ?? 0,
          maxLedgerLag: config.maxLedgerLag ?? 5,
          timeoutMs: config.timeoutMs ?? 5_000,
        },
        rpc: options.rpcFactory?.(config, options.allowHttp ?? false) ?? new RpcServer(config.url, { allowHttp: options.allowHttp ?? false }),
      }))
      .sort((a, b) => a.config.priority - b.config.priority);
  }

  private readonly instrumentation?: InstrumentationOptions;

  private emit(rawEvent: RpcInstrumentationEvent): void {
    const options = this.instrumentation;
    if (!isInstrumentationEnabled(options)) return;
    const event = rawEvent.error === undefined ? rawEvent : { ...rawEvent, error: safeError(rawEvent.error, this.urls) };
    if (options.onEvent) {
      try { options.onEvent(event); } catch { /* observability must not affect RPC calls */ }
    }
    if (options.tracer) {
      try {
        const attributes = Object.fromEntries(
          Object.entries(event.attributes).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined),
        );
        const span = options.tracer.startSpan(`escrow.${event.name}`, { attributes });
        if (event.error !== undefined) {
          span.recordException(event.error instanceof Error ? event.error : new Error(String(event.error)));
          span.setStatus({ code: 2, message: event.error instanceof Error ? event.error.message : String(event.error) });
        } else {
          span.setStatus({ code: 1 });
        }
        span.end();
      } catch { /* observability must not affect RPC calls */ }
    }
  }

  get urls(): readonly string[] { return this.providers.map(({ config }) => config.url); }

  /** Probe all endpoints and return healthy endpoints in priority order. */
  async healthyProviders(): Promise<readonly { url: string; rpc: RpcServer; priority: number }[]> {
    const health = await Promise.all(this.providers.map(async (provider): Promise<RpcProviderHealth> => {
      try {
        const ledger = await withTimeout(provider.rpc.getLatestLedger(), provider.config.timeoutMs, provider.config.url);
        const getNetwork = (provider.rpc as Partial<Pick<RpcServer, "getNetwork">>).getNetwork;
        if (this.networkPassphrase && typeof getNetwork === "function") {
          const network = await withTimeout(getNetwork.call(provider.rpc), provider.config.timeoutMs, provider.config.url);
          if (network.passphrase !== this.networkPassphrase) {
            throw new Error(`RPC provider ${provider.config.url} reports a different network passphrase.`);
          }
        }
        return { url: provider.config.url, priority: provider.config.priority, latestLedger: ledger.sequence, healthy: true };
      } catch (error) {
        return { url: provider.config.url, priority: provider.config.priority, latestLedger: -1, healthy: false, error };
      }
    }));
    if (health.some((item) => item.error instanceof Error && /different network passphrase/.test(item.error.message))) {
      throw new Error("RPC providers report different network passphrases; refusing to fail over across networks.");
    }
    const freshest = Math.max(...health.map((item) => item.latestLedger));
    if (isInstrumentationEnabled(this.instrumentation)) {
      for (const item of health) {
        const provider = this.providers.find((candidate) => candidate.config.url === item.url)!;
        if (provider.lastHealthy === undefined || provider.lastHealthy !== item.healthy) {
          provider.lastHealthy = item.healthy;
          this.emit({
            name: "rpc.health",
            spanName: "escrow.rpc.health",
            durationMs: 0,
            attributes: {
              "rpc.endpoint.url": safeEndpoint(item.url),
              "rpc.provider.priority": item.priority,
              "rpc.latest.ledger": item.latestLedger,
              "rpc.ledger.lag": item.latestLedger < 0 || freshest < 0 ? -1 : freshest - item.latestLedger,
              "rpc.healthy": item.healthy,
              "error.type": item.error === undefined ? "none" : errorClass(item.error),
            },
            ...(item.error === undefined ? {} : { error: item.error }),
          });
        }
      }
    }
    const usable = health.filter((item) => {
      const provider = this.providers.find((candidate) => candidate.config.url === item.url)!;
      return item.healthy && item.latestLedger >= freshest - provider.config.maxLedgerLag;
    });
    if (usable.length === 0) {
      const details = health.map((item) => `${item.url}: ${item.error instanceof Error ? item.error.message : "unhealthy"}`).join("; ");
      throw new Error(`No healthy RPC provider is available. ${details}`);
    }
    const usableUrls = new Set(usable.map((item) => item.url));
    return this.providers
      .filter((provider) => usableUrls.has(provider.config.url))
      .map((provider) => ({ url: provider.config.url, rpc: provider.rpc, priority: provider.config.priority }));
  }

  /** Return the highest-priority provider that is healthy and sufficiently fresh. */
  async select(): Promise<{ url: string; rpc: RpcServer; priority: number }> {
    return (await this.healthyProviders())[0]!;
  }

  /** Run an idempotent read against the preferred endpoint, then fail over. */
  async withReadFailover<T>(operation: (rpc: RpcServer) => Promise<T>): Promise<T> {
    const providers = await this.healthyProviders();
    let lastError: unknown;
    for (const [index, provider] of providers.entries()) {
      try { return await operation(provider.rpc); }
      catch (error) {
        lastError = error;
        const next = providers[index + 1];
        if (next) {
          this.emit({
            name: "rpc.failover",
            spanName: "escrow.rpc.failover",
            durationMs: 0,
            attributes: {
              "rpc.endpoint.url": safeEndpoint(provider.url),
              "rpc.failover.to": safeEndpoint(next.url),
              "rpc.provider.priority": provider.priority,
              "error.type": errorClass(error),
            },
            error,
          });
        }
      }
    }
    throw lastError ?? new Error("All RPC providers failed the read.");
  }
}
