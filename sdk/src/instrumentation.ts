// Optional OpenTelemetry instrumentation (issue #129).
//
// This module deliberately does **not** import `@opentelemetry/api` at
// runtime. The API is an optional peer dependency: a server that never wires
// instrumentation pays nothing (the helpers below return before touching a
// clock or allocating an attribute object beyond the caller's own object),
// and an integrator who already runs OTel passes their tracer in.
//
// `otelTracer()` and `otelMeter()` are the places that resolve the peer
// dependency, and they do so lazily so that bundlers can drop them when
// they are unused.
//
// Privacy (threat model T9): spans identify the contract, the function, the
// numeric escrow id and a transaction hash. Account addresses are **not**
// included unless `includeAddresses` is explicitly set.

/** Phases an escrow call goes through, in order. */
export type EscrowSpanName = "simulate" | "sign" | "submit" | "confirm";

/** Standard, non-secret span attributes. Addresses are opt-in. */
export interface EscrowSpanAttributes {
  /** The escrow contract being called. */
  "contract.id": string;
  /** The contract entry point, e.g. `"release"`. */
  "contract.function": string;
  /** Numeric escrow id, serialised so OTel keeps it as a string attribute. */
  "escrow.id"?: string;
  /** Submitted transaction hash, once known. */
  "tx.hash"?: string;
  /** Number of confirmation polls after the initial submission. */
  "retry.count"?: number;
  /**
   * Opt-in only (`includeAddresses: true`). Never set by default: addresses
   * can be personal data, and a trace backend is not the place to leak them.
   */
  "account.address"?: string;
  [key: string]: string | number | boolean | undefined;
}

/** The subset of an OTel `Span` this package uses. */
export interface EscrowSpan {
  /** Set a single attribute on the span. */
  setAttribute(key: string, value: string | number | boolean): void;
  /** Set the span's status (`code` 1 = ok, 2 = error). */
  setStatus(status: { code: number; message?: string }): void;
  /** Record an exception against the span. */
  recordException(error: Error): void;
  /** End the span. */
  end(): void;
}

/** The subset of an OTel `Tracer` this package uses. */
export interface EscrowTracer {
  /** Start and return a new {@link EscrowSpan}. */
  startSpan(name: string, options?: { attributes?: Record<string, string | number | boolean> }): EscrowSpan;
}

/**
 * Attributes on the phase metrics. Deliberately low cardinality: the phase,
 * the contract method and the error class (`"none"` when the phase passed).
 * Never addresses, escrow ids, transaction hashes or `condition_ref`
 * (threat model T9).
 */
export interface EscrowMetricAttributes {
  /** Which phase finished. */
  "escrow.phase": EscrowSpanName;
  /** The contract entry point, e.g. `"release"`. */
  "contract.function": string;
  /** Error class name when the phase failed, otherwise `"none"`. */
  "error.type": string;
  [key: string]: string | number | boolean | undefined;
}

/** The subset of an OTel `Histogram` this package uses. */
export interface EscrowHistogram {
  /** Record one value, in the unit the histogram was created with. */
  record(value: number, attributes?: EscrowMetricAttributes): void;
}

/** The subset of an OTel `Counter` this package uses. */
export interface EscrowCounter {
  /** Add to the counter. */
  add(value: number, attributes?: EscrowMetricAttributes): void;
}

/** The subset of an OTel `Meter` this package uses. */
export interface EscrowMeter {
  /** Create (or return the existing) histogram with this name. */
  createHistogram(name: string, options?: { unit?: string; description?: string }): EscrowHistogram;
  /** Create (or return the existing) counter with this name. */
  createCounter(name: string, options?: { unit?: string; description?: string }): EscrowCounter;
}

/** Names delivered through the SDK instrumentation event hook. */
export type EscrowInstrumentationEventName = EscrowSpanName | "rpc.health" | "rpc.failover";

/** A completed phase or RPC-provider event, for integrators who don't use OTel. */
export interface EscrowInstrumentationEvent {
  /** Which phase finished. */
  name: EscrowInstrumentationEventName;
  /** Full OTel span name, e.g. `"escrow.simulate"`. */
  spanName: string;
  /** Wall-clock duration of the phase, in milliseconds. */
  durationMs: number;
  /**
   * Attributes captured for the span. Addresses appear here only when
   * `includeAddresses` is enabled.
   */
  attributes: Record<string, string | number | boolean | undefined>;
  /** Set when the phase failed. */
  error?: unknown;
}

/** A provider-health or read-failover event emitted by {@link RpcProviderPool}. */
export interface RpcInstrumentationEvent extends EscrowInstrumentationEvent {
  /** `rpc.health` for a health observation or `rpc.failover` for a read retry. */
  name: "rpc.health" | "rpc.failover";
  /** The full OTel-style event name. */
  spanName: string;
  /** Zero for instantaneous provider events. */
  durationMs: 0;
  /** Provider details, with query strings removed from endpoint URLs. */
  attributes: Record<string, string | number | boolean | undefined>;
  /** The error that caused an unhealthy result or failover, when applicable. */
  error?: unknown;
}

/** All events delivered to an SDK instrumentation `onEvent` hook. */
export type EscrowInstrumentationEventOrRpcEvent = EscrowInstrumentationEvent;

/** Optional instrumentation for an {@link EscrowClient}: an OTel tracer, an OTel meter and/or a per-phase event hook. */
export interface InstrumentationOptions {
  /**
   * An OTel-compatible tracer. Passing one enables spans; leaving it out
   * keeps the instrumentation a no-op unless `meter` or `onEvent` is set.
   */
  tracer?: EscrowTracer;
  /**
   * An OTel-compatible meter. Passing one records an
   * `escrow.phase.duration` histogram (milliseconds) for every phase and an
   * `escrow.phase.errors` counter for every failed phase, both tagged with
   * the phase, the contract method and the error class only.
   */
  meter?: EscrowMeter;
  /**
   * Hook for integrators who want timing and provider visibility without
   * pulling in OTel. Called once per completed (or failed) phase, and for
   * provider health changes or read failovers when a provider pool is used.
   */
  onEvent?: (event: EscrowInstrumentationEventOrRpcEvent) => void;
  /**
   * Include account addresses in span attributes. Default `false` — see
   * threat model T9. Only enable this when your trace backend is cleared for
   * the addresses involved.
   */
  includeAddresses?: boolean;
}

const SPAN_PREFIX = "escrow.";

/** The full OTel span name for a phase, e.g. `spanName("simulate")` → `"escrow.simulate"`. */
export function spanName(name: EscrowSpanName): string {
  return `${SPAN_PREFIX}${name}`;
}

/** True when the options actually do something; used to skip all work. */
export function isInstrumentationEnabled(options: InstrumentationOptions | undefined): options is InstrumentationOptions {
  return Boolean(options && (options.tracer || options.meter || options.onEvent));
}

/** Histogram recording each phase's duration in milliseconds. */
export const PHASE_DURATION_METRIC = "escrow.phase.duration";
/** Counter recording each failed phase. */
export const PHASE_ERRORS_METRIC = "escrow.phase.errors";

interface PhaseInstruments {
  duration: EscrowHistogram;
  errors: EscrowCounter;
}

// One pair of instruments per meter, created on first use. OTel meters
// already dedupe by name, but caching keeps a fake or hand-rolled meter
// from seeing a fresh instrument on every phase.
const instrumentsByMeter = new WeakMap<EscrowMeter, PhaseInstruments>();

function errorClass(error: unknown): string {
  if (error === undefined) return "none";
  const name = error instanceof Error ? error.constructor?.name || error.name : "";
  // Class names only. Anything that does not look like one (a minified or
  // hand-set name carrying an address, say) collapses to a fixed bucket so
  // the attribute stays low cardinality.
  return /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(name) ? name : "Error";
}

function recordPhaseMetric(
  options: InstrumentationOptions,
  name: EscrowSpanName,
  attributes: EscrowSpanAttributes,
  durationMs: number,
  error: unknown,
): void {
  if (!options.meter) return;
  try {
    let instruments = instrumentsByMeter.get(options.meter);
    if (!instruments) {
      instruments = {
        duration: options.meter.createHistogram(PHASE_DURATION_METRIC, {
          unit: "ms",
          description: "Duration of one escrow transaction phase",
        }),
        errors: options.meter.createCounter(PHASE_ERRORS_METRIC, {
          unit: "{error}",
          description: "Failed escrow transaction phases",
        }),
      };
      instrumentsByMeter.set(options.meter, instruments);
    }
    const metricAttributes: EscrowMetricAttributes = {
      "escrow.phase": name,
      "contract.function": attributes["contract.function"],
      "error.type": errorClass(error),
    };
    instruments.duration.record(durationMs, metricAttributes);
    if (error !== undefined) instruments.errors.add(1, metricAttributes);
  } catch {
    // An observability hook must never break a payment.
  }
}

function toOtelAttributes(attributes: EscrowSpanAttributes): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * Run `work` inside one span and emit one `onEvent`. With instrumentation
 * disabled this is a straight `return work()` — no clock read, no allocation
 * of a span, no try/catch that changes behaviour.
 */
export async function tracePhase<T>(
  options: InstrumentationOptions | undefined,
  name: EscrowSpanName,
  attributes: EscrowSpanAttributes,
  work: () => Promise<T>,
): Promise<T> {
  if (!isInstrumentationEnabled(options)) return work();

  const startedAt = Date.now();
  const span = options.tracer?.startSpan(spanName(name), { attributes: toOtelAttributes(attributes) });
  let failure: unknown;
  try {
    const result = await work();
    span?.setStatus({ code: 1 });
    return result;
  } catch (error) {
    failure = error;
    span?.recordException(error instanceof Error ? error : new Error(String(error)));
    span?.setStatus({ code: 2, message: error instanceof Error ? error.message : String(error) });
    throw error;
  } finally {
    span?.end();
    const durationMs = Date.now() - startedAt;
    recordPhaseMetric(options, name, attributes, durationMs, failure);
    if (options.onEvent) {
      try {
        options.onEvent({
          name,
          spanName: spanName(name),
          durationMs,
          attributes: { ...attributes },
          ...(failure !== undefined ? { error: failure } : {}),
        });
      } catch {
        // An observability hook must never break a payment.
      }
    }
  }
}

/**
 * An in-progress span for phases whose boundaries live inside a callback
 * (submit ends at `onSubmitted`; confirm ends when polling finishes).
 * Disabled instrumentation gets a no-op handle with a mutable attribute bag.
 */
export interface PhaseSpan {
  readonly attributes: EscrowSpanAttributes;
  /** Mark the phase as started (only needed when confirm starts mid-flight). */
  start(): void;
  end(error?: unknown): void;
}

export function beginPhase(
  options: InstrumentationOptions | undefined,
  name: EscrowSpanName,
  attributes: EscrowSpanAttributes,
): PhaseSpan {
  if (!isInstrumentationEnabled(options)) {
    return { attributes, start() {}, end() {} };
  }

  let startedAt = Date.now();
  let span: EscrowSpan | undefined;
  let ended = false;
  const open = () => {
    span = options.tracer?.startSpan(spanName(name), { attributes: toOtelAttributes(attributes) });
    startedAt = Date.now();
  };
  if (name !== "confirm") open();

  return {
    attributes,
    start() {
      if (!span) open();
    },
    end(error?: unknown) {
      if (ended) return;
      ended = true;
      span = span ?? options.tracer?.startSpan(spanName(name), { attributes: toOtelAttributes(attributes) });
      // Attributes such as `tx.hash` and `retry.count` are only known at the
      // end; re-apply the whole bag so the tracer sees the final values.
      if (span) {
        for (const [key, value] of Object.entries(toOtelAttributes(attributes))) {
          span.setAttribute(key, value);
        }
      }
      if (error !== undefined) {
        span?.recordException(error instanceof Error ? error : new Error(String(error)));
        span?.setStatus({ code: 2, message: error instanceof Error ? error.message : String(error) });
      } else {
        span?.setStatus({ code: 1 });
      }
      span?.end();
      const durationMs = Date.now() - startedAt;
      recordPhaseMetric(options, name, attributes, durationMs, error);
      if (options.onEvent) {
        try {
          options.onEvent({
            name,
            spanName: spanName(name),
            durationMs,
            attributes: { ...attributes },
            ...(error !== undefined ? { error } : {}),
          });
        } catch {
          // Ignore observer failures.
        }
      }
    },
  };
}

/**
 * Resolve the OpenTelemetry API at call time. Returns `undefined` when the
 * optional peer dependency isn't installed, so callers can pass the result
 * straight into `InstrumentationOptions.tracer` without a guard.
 *
 * ```ts
 * const instrumentation = { tracer: await otelTracer(), onEvent: console.debug };
 * ```
 */
export async function otelTracer(options: { tracerName?: string; version?: string } = {}): Promise<EscrowTracer | undefined> {
  try {
    // A variable specifier keeps TypeScript/bundlers from requiring the
    // optional peer at build time. Vite/Rollup leaves it as a runtime import.
    const specifier = "@opentelemetry/api";
    const api = (await import(/* @vite-ignore */ specifier)) as {
      trace?: { getTracer(name: string, version?: string): EscrowTracer };
    };
    return api.trace?.getTracer(options.tracerName ?? "@docforum/escrow-sdk", options.version);
  } catch {
    return undefined;
  }
}

/**
 * Resolve the OpenTelemetry API at call time. Returns `undefined` when the
 * optional peer dependency isn't installed, so callers can pass the result
 * straight into `InstrumentationOptions.meter` without a guard.
 *
 * ```ts
 * const instrumentation = { tracer: await otelTracer(), meter: await otelMeter() };
 * ```
 */
export async function otelMeter(options: { meterName?: string; version?: string } = {}): Promise<EscrowMeter | undefined> {
  try {
    const specifier = "@opentelemetry/api";
    const api = (await import(/* @vite-ignore */ specifier)) as {
      metrics?: { getMeter(name: string, version?: string): EscrowMeter };
    };
    return api.metrics?.getMeter(options.meterName ?? "@docforum/escrow-sdk", options.version);
  } catch {
    return undefined;
  }
}
