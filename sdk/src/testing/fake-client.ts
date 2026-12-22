import type {
  CreatedEscrow,
  CreateEscrowParams,
  Escrow,
  EscrowStatus,
  GetRecentEscrowsOptions,
  RecentEscrow,
  ReleaseOrRefundParams,
  UniqueCreateEscrowParams,
  UniqueCreateEscrowResult,
} from "../index.js";
import { recentEscrowIds } from "../index.js";
import { signerAddress } from "../signers/types.js";

/**
 * Configuration accepted by {@link FakeEscrowClient}. Mirrors the shape of
 * `EscrowClientConfig` so tests can swap the real client for the fake.
 * Only the injectable clock is used by the in-memory implementation.
 */
export interface FakeEscrowClientConfig {
  /** Returns the current time in unix seconds. Defaults to the wall clock. */
  clock?: () => bigint;
  [key: string]: unknown;
}

/** Kinds of failure {@link FakeEscrowClient.failNext} can inject. */
export type FakeFailureKind = "timeout" | "rpcError" | "notFundedRace";
/** Client methods a failure can be queued for. */
export type FakeOperation = "createEscrow" | "getStatus" | "getEscrow" | "release" | "refund";

/** One queued failure for {@link FakeEscrowClient.failNext}. */
export interface FakeFailure {
  kind: FakeFailureKind;
  /** For a simulated concurrent settlement, the competing transaction's result. */
  winner?: "Released" | "Refunded";
}

/** Error codes the fake throws, mirroring the contract errors it models plus transport failures. */
export type FakeEscrowErrorCode =
  | "NotFound"
  | "InvalidAmount"
  | "Unauthorized"
  | "NotFunded"
  | "InvalidRefundAfter"
  | "Timeout"
  | "RpcError";

/** Error thrown by {@link FakeEscrowClient}; `code` says which rule or failure triggered it. */
export class FakeEscrowError extends Error {
  constructor(readonly code: FakeEscrowErrorCode) {
    super(code);
    this.name = "FakeEscrowError";
  }
}

/** A deterministic unix-seconds clock for timeout and race tests. */
export class FakeClock {
  constructor(private currentTime: bigint) {}

  /** Current time in unix seconds. */
  now(): bigint {
    return this.currentTime;
  }

  /** Move the clock forward by `seconds`; it never moves backwards. */
  advanceBy(seconds: bigint | number): void {
    const interval = BigInt(seconds);
    if (interval < 0n) throw new RangeError("FakeClock cannot move backwards");
    this.currentTime += interval;
  }
}

interface FakeEscrowRecord extends Escrow {
  id: bigint;
}

/**
 * In-memory implementation of EscrowClient for consumer unit tests.
 * It models the public contract rules, but deliberately does not model
 * token balances, fees, RPC simulation, or cryptographic signatures.
 */
export class FakeEscrowClient {
  private readonly escrows = new Map<bigint, FakeEscrowRecord>();
  /**
   * Terminal statuses that outlive record reclamation (docs/adr/0013):
   * settlement deletes the stored record but keeps answering `getStatus`,
   * which is exactly the state `getRecentEscrows` must fall back through.
   */
  private readonly settledStatuses = new Map<bigint, EscrowStatus>();
  /** `(payer, conditionRef)` → id for `unique: true` creations; survives settlement like the contract's index. */
  private readonly uniqueRefs = new Map<string, bigint>();
  private readonly failures: Array<{ operation: FakeOperation; failure: FakeFailure }> = [];
  private nextId = 0n;
  private nextTx = 0;
  private readonly clock: () => bigint;

  /**
   * @param config - See {@link FakeEscrowClientConfig}. Only `clock` is read;
   * other keys are accepted for signature compatibility with `EscrowClient`.
   */
  constructor(config: FakeEscrowClientConfig) {
    this.clock = config.clock ?? (() => BigInt(Math.floor(Date.now() / 1000)));
  }

  /** Queue one deterministic transport or concurrent-settlement failure. */
  failNext(operation: FakeOperation, failure: FakeFailure): void {
    this.failures.push({ operation, failure });
  }

  /**
   * Record a new `Funded` escrow, validating amount and `refundAfter` like the
   * contract. With `unique: true`, a repeated `(payer, conditionRef)` returns
   * the existing escrow (`existing: true`, no transaction), as the real client
   * does. Unlike the real client, it doesn't check the existing escrow's terms.
   */
  createEscrow(params: UniqueCreateEscrowParams): Promise<UniqueCreateEscrowResult>;
  createEscrow(params: CreateEscrowParams): Promise<CreatedEscrow>;
  async createEscrow(
    params: CreateEscrowParams | UniqueCreateEscrowParams,
  ): Promise<CreatedEscrow | UniqueCreateEscrowResult> {
    this.maybeFail("createEscrow");
    const uniqueKey = params.unique === true ? `${signerAddress(params.payer)}|${params.conditionRef}` : undefined;
    const existingId = uniqueKey === undefined ? undefined : this.uniqueRefs.get(uniqueKey);
    if (existingId !== undefined) {
      return {
        escrowId: existingId,
        txHash: undefined,
        existing: true,
        status: await this.getStatus(existingId),
      };
    }
    if (params.amount <= 0n) throw new FakeEscrowError("InvalidAmount");
    if (params.refundAfter !== undefined && params.refundAfter <= this.clock()) {
      throw new FakeEscrowError("InvalidRefundAfter");
    }

    const escrowId = this.nextId++;
    if (uniqueKey !== undefined) this.uniqueRefs.set(uniqueKey, escrowId);
    this.escrows.set(escrowId, {
      id: escrowId,
      payer: signerAddress(params.payer),
      payee: params.payee,
      token: params.token,
      amount: params.amount,
      conditionRef: params.conditionRef,
      releasers: [params.releaser],
      threshold: 1,
      refundAfter: params.refundAfter,
      releaseNotBefore: params.releaseNotBefore,
      feeRecipient: params.feeRecipient,
      feeBps: params.feeBps,
      notifyPayee: params.notifyPayee ?? false,
      refundTo: params.refundTo ?? signerAddress(params.payer),
      requiresAcceptance: params.requiresAcceptance ?? false,
      status: "Funded",
    });
    const txHash = `fake-tx-${++this.nextTx}`;
    return uniqueKey === undefined ? { escrowId, txHash } : { escrowId, txHash, existing: false };
  }

  /** Status of an escrow; survives settlement like the contract's `Status` entry. */
  async getStatus(escrowId: bigint): Promise<EscrowStatus> {
    this.maybeFail("getStatus");
    const record = this.escrows.get(escrowId);
    if (record) return record.status;
    const settled = this.settledStatuses.get(escrowId);
    if (settled !== undefined) return settled;
    throw new FakeEscrowError("NotFound");
  }

  /** Full escrow record; throws `NotFound` for an unknown **or reclaimed** id. */
  async getEscrow(escrowId: bigint): Promise<Escrow> {
    this.maybeFail("getEscrow");
    const { id: _id, ...record } = this.getRecord(escrowId);
    return { ...record };
  }

  /**
   * Read-only: the id the next `createEscrow` will assign, mirroring the
   * contract's `next_escrow_id()` counter. `0n` until the first escrow exists.
   */
  async nextEscrowId(): Promise<bigint> {
    return this.nextId;
  }

  /**
   * Read-only: the `count` most recent escrows, newest first, mirroring
   * `EscrowClient.getRecentEscrows` (issue #537). Settled escrows have their
   * record reclaimed (docs/adr/0013), so they contribute
   * `{ escrow, status }` with `escrow: undefined` and the surviving terminal
   * status — the same reclaimed-id fallback the real client implements.
   * Ignores chunking options: there is no RPC to batch for.
   */
  async getRecentEscrows(
    count: number,
    options: Pick<GetRecentEscrowsOptions, "before"> = {},
  ): Promise<RecentEscrow[]> {
    const ids = recentEscrowIds(await this.nextEscrowId(), count, options.before);
    return ids.map((id) => {
      const record = this.escrows.get(id);
      if (record) {
        const { id: _id, ...escrow } = record;
        return { id, escrow: { ...escrow }, status: record.status };
      }
      const status = this.settledStatuses.get(id);
      if (status === undefined) throw new FakeEscrowError("NotFound");
      return { id, escrow: undefined, status };
    });
  }

  /** Release to the payee; only a releaser may, and only while `Funded`. */
  async release(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.loadSettleable(params.escrowId);
    this.maybeFail("release", record);
    this.requireFunded(record);
    if (record.threshold !== 1 || !record.releasers.includes(signerAddress(params.caller))) {
      throw new FakeEscrowError("Unauthorized");
    }
    record.status = "Released";
    this.reclaim(record);
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /** Refund the payer; a releaser may at any time, anyone once `refundAfter` has passed. */
  async refund(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.loadSettleable(params.escrowId);
    this.maybeFail("refund", record);
    this.requireFunded(record);
    const caller = signerAddress(params.caller);
    const timeoutPassed = record.refundAfter !== undefined && this.clock() >= record.refundAfter;
    if (!record.releasers.includes(caller) && !timeoutPassed) {
      throw new FakeEscrowError("Unauthorized");
    }
    record.status = "Refunded";
    this.reclaim(record);
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  private getRecord(escrowId: bigint): FakeEscrowRecord {
    const record = this.escrows.get(escrowId);
    if (!record) throw new FakeEscrowError("NotFound");
    return record;
  }

  /**
   * Record for a settlement attempt: a settled escrow has no record anymore,
   * but the contract's `load` answers `NotFunded` for it, not `NotFound`, and
   * a second settlement must keep reporting exactly that.
   */
  private loadSettleable(escrowId: bigint): FakeEscrowRecord {
    try {
      return this.getRecord(escrowId);
    } catch (error) {
      if (error instanceof FakeEscrowError && error.code === "NotFound" && this.settledStatuses.has(escrowId)) {
        throw new FakeEscrowError("NotFunded");
      }
      throw error;
    }
  }

  private requireFunded(record: FakeEscrowRecord): void {
    if (record.status !== "Funded") throw new FakeEscrowError("NotFunded");
  }

  private maybeFail(operation: FakeOperation, record?: FakeEscrowRecord): void {
    const index = this.failures.findIndex((queued) => queued.operation === operation);
    if (index < 0) return;
    const [{ failure }] = this.failures.splice(index, 1);

    if (failure.kind === "notFundedRace") {
      if (!record) throw new FakeEscrowError("NotFunded");
      record.status = failure.winner ?? (operation === "release" ? "Refunded" : "Released");
      this.reclaim(record);
      throw new FakeEscrowError("NotFunded");
    }
    throw new FakeEscrowError(failure.kind === "timeout" ? "Timeout" : "RpcError");
  }

  /**
   * Delete a settled escrow's stored record while keeping its terminal status
   * answerable, exactly as the contract's reclamation does (docs/adr/0013).
   */
  private reclaim(record: FakeEscrowRecord): void {
    this.settledStatuses.set(record.id, record.status);
    this.escrows.delete(record.id);
  }
}
