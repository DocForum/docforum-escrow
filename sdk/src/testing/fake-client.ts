import type {
  AcceptParams,
  CancelParams,
  CreatedEscrow,
  CreateEscrowParams,
  Escrow,
  EscrowStatus,
  ReleaseOrRefundParams,
  UniqueCreateEscrowParams,
  UniqueCreateEscrowResult,
} from "../index.js";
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
export type FakeOperation =
  | "createEscrow"
  | "getStatus"
  | "getEscrow"
  | "release"
  | "refund"
  | "accept"
  | "cancel";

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
  | "InvalidReleaseNotBefore"
  | "AcceptanceRequired"
  | "AcceptanceNotConfigured"
  | "AlreadyAccepted"
  | "ReleaseTooEarly"
  | "Timeout"
  | "RpcError";

/** Error thrown by {@link FakeEscrowClient}; `code` says which rule or failure triggered it. */
export class FakeEscrowError extends Error {
  constructor(readonly code: FakeEscrowErrorCode) {
    super(code);
    this.name = "FakeEscrowError";
  }
}

/** Bookkeeping record of where a settled escrow's funds were routed. */
export interface FakeSettlement {
  /** Identifier of the settled escrow. */
  escrowId: bigint;
  /** Terminal status of the escrow. */
  status: Exclude<EscrowStatus, "Funded">;
  /** Token contract address. */
  token: string;
  /** Destination address that received the funds (`payee` on release, `refundTo` on refund/cancel). */
  recipient: string;
  /** Amount transferred on settlement. */
  amount: bigint;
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
 *
 * Contract rules modelled vs. deliberately omitted:
 *
 * | Contract rule | Modelled in `FakeEscrowClient`? | Notes |
 * | :--- | :---: | :--- |
 * | Positive amount & `refundAfter` / `releaseNotBefore` bounds | Yes | Throws `InvalidAmount`, `InvalidRefundAfter`, `InvalidReleaseNotBefore` |
 * | Single-releaser auth, payee voluntary refund & timeout refund | Yes | Mirrors `release_checks` and `refund_checks_for_caller` |
 * | `releaseNotBefore` time lock (`ReleaseTooEarly`) | Yes | Checked against the injectable `clock` |
 * | Payee acceptance gate (`AcceptanceRequired`, `accept`, `cancel`) | Yes | Enforces `AcceptanceRequired`, `AcceptanceNotConfigured`, `AlreadyAccepted` |
 * | Storage reclamation on settlement (ADR 0013) | Yes | `getEscrow` throws `NotFound` after settlement; `getStatus` still answers; writes throw `NotFunded` |
 * | `refundTo` payout destination bookkeeping | Yes | Recorded in {@link FakeEscrowClient.getSettlement} |
 * | `unique: true` idempotency index | Yes | Survives settlement; does not compare existing terms |
 * | Token transfers, balances, allowances & solvency liability | No | No token ledger state is maintained |
 * | Protocol fee deduction (`feeRecipient` / `feeBps`) & split payouts | No | Full `amount` is recorded to `payee` |
 * | M-of-N quorum approvals, pooled rounds, streaming & schedules | No | Single-releaser escrows only |
 * | Payee callbacks (`notifyPayee`), pause gate, RPC simulation & signatures | No | Use {@link FakeEscrowClient.failNext} to inject transport/race errors |
 */
export class FakeEscrowClient {
  private readonly escrows = new Map<bigint, FakeEscrowRecord>();
  /** Persistent terminal/active status per escrow id; survives record reclamation (ADR 0013). */
  private readonly statuses = new Map<bigint, EscrowStatus>();
  /** Settlement destination bookkeeping (`payee` on release, `refundTo` on refund/cancel). */
  private readonly settlements = new Map<bigint, FakeSettlement>();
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
   * Returns the recorded settlement bookkeeping for a settled escrow, or
   * `undefined` if the escrow does not exist or is still `Funded`.
   */
  getSettlement(escrowId: bigint): FakeSettlement | undefined {
    const settlement = this.settlements.get(escrowId);
    return settlement ? { ...settlement } : undefined;
  }

  /**
   * Record a new `Funded` escrow, validating amount, `refundAfter`, and
   * `releaseNotBefore` like the contract. With `unique: true`, a repeated
   * `(payer, conditionRef)` returns the existing escrow (`existing: true`,
   * no transaction), as the real client does. Unlike the real client, it
   * doesn't check the existing escrow's terms.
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
      return { escrowId: existingId, txHash: undefined, existing: true, status: this.getStatusValue(existingId) };
    }
    const now = this.clock();
    if (params.amount <= 0n) throw new FakeEscrowError("InvalidAmount");
    if (params.refundAfter !== undefined && params.refundAfter <= now) {
      throw new FakeEscrowError("InvalidRefundAfter");
    }
    if (
      params.releaseNotBefore !== undefined &&
      (params.releaseNotBefore < now ||
        (params.refundAfter !== undefined && params.releaseNotBefore > params.refundAfter))
    ) {
      throw new FakeEscrowError("InvalidReleaseNotBefore");
    }

    const escrowId = this.nextId++;
    if (uniqueKey !== undefined) this.uniqueRefs.set(uniqueKey, escrowId);
    const payerAddr = signerAddress(params.payer);
    this.escrows.set(escrowId, {
      id: escrowId,
      payer: payerAddr,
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
      refundTo: params.refundTo ?? payerAddr,
      requiresAcceptance: params.requiresAcceptance ?? false,
      acceptedAt: undefined,
      status: "Funded",
    });
    this.statuses.set(escrowId, "Funded");
    const txHash = `fake-tx-${++this.nextTx}`;
    return uniqueKey === undefined ? { escrowId, txHash } : { escrowId, txHash, existing: false };
  }

  /** Status of an escrow; keeps answering after settlement; throws `NotFound` for an unknown id. */
  async getStatus(escrowId: bigint): Promise<EscrowStatus> {
    this.maybeFail("getStatus");
    return this.getStatusValue(escrowId);
  }

  /**
   * Full escrow record while `Funded`; throws `NotFound` for an unknown id
   * **and** for a settled (`Released`, `Refunded`, or `Cancelled`) escrow whose
   * record has been reclaimed (ADR 0013).
   */
  async getEscrow(escrowId: bigint): Promise<Escrow> {
    this.maybeFail("getEscrow");
    const record = this.escrows.get(escrowId);
    if (!record) throw new FakeEscrowError("NotFound");
    const { id: _id, ...rest } = record;
    return { ...rest };
  }

  /**
   * Records the payee's acceptance on an escrow created with `requiresAcceptance: true`.
   * Only the stored payee may accept, once, while `Funded`.
   */
  async accept(params: AcceptParams): Promise<{ txHash: string }> {
    const record = this.loadFunded(params.escrowId, "accept");
    const caller = signerAddress(params.payee);
    if (caller !== record.payee) throw new FakeEscrowError("Unauthorized");
    if (!record.requiresAcceptance) throw new FakeEscrowError("AcceptanceNotConfigured");
    if (record.acceptedAt !== undefined) throw new FakeEscrowError("AlreadyAccepted");
    record.acceptedAt = this.clock();
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Payer-side withdrawal before the payee accepts: settles the escrow as
   * `Cancelled`, routes funds to `refundTo`, and reclaims the escrow record.
   */
  async cancel(params: CancelParams): Promise<{ txHash: string }> {
    const record = this.loadFunded(params.escrowId, "cancel");
    const caller = signerAddress(params.payer);
    if (caller !== record.payer) throw new FakeEscrowError("Unauthorized");
    if (!record.requiresAcceptance) throw new FakeEscrowError("AcceptanceNotConfigured");
    if (record.acceptedAt !== undefined) throw new FakeEscrowError("AlreadyAccepted");
    this.settleRecord(record, "Cancelled", record.refundTo);
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Release to the payee; only a releaser may, only while `Funded`, only once
   * `releaseNotBefore` has been reached (`ReleaseTooEarly`), and only after
   * payee acceptance when `requiresAcceptance` is set (`AcceptanceRequired`).
   */
  async release(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.loadFunded(params.escrowId, "release");
    if (record.threshold !== 1 || !record.releasers.includes(signerAddress(params.caller))) {
      throw new FakeEscrowError("Unauthorized");
    }
    if (record.releaseNotBefore !== undefined && this.clock() < record.releaseNotBefore) {
      throw new FakeEscrowError("ReleaseTooEarly");
    }
    if (record.requiresAcceptance && record.acceptedAt === undefined) {
      throw new FakeEscrowError("AcceptanceRequired");
    }
    this.settleRecord(record, "Released", record.payee);
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Refund to `refundTo`; a releaser or the stored payee (voluntary refund)
   * may call at any time while `Funded`, or anyone once `refundAfter` has passed.
   */
  async refund(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.loadFunded(params.escrowId, "refund");
    const caller = signerAddress(params.caller);
    const isPayee = caller === record.payee;
    const isReleaser = record.threshold === 1 && record.releasers.includes(caller);
    const timeoutPassed = record.refundAfter !== undefined && this.clock() >= record.refundAfter;
    if (!isPayee && !isReleaser && !timeoutPassed) {
      throw new FakeEscrowError("Unauthorized");
    }
    this.settleRecord(record, "Refunded", record.refundTo);
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  private getStatusValue(escrowId: bigint): EscrowStatus {
    const status = this.statuses.get(escrowId);
    if (!status) throw new FakeEscrowError("NotFound");
    return status;
  }

  private loadFunded(escrowId: bigint, operation: FakeOperation): FakeEscrowRecord {
    const record = this.escrows.get(escrowId);
    if (!record) {
      if (this.statuses.has(escrowId)) {
        this.maybeFail(operation);
        throw new FakeEscrowError("NotFunded");
      }
      throw new FakeEscrowError("NotFound");
    }
    this.maybeFail(operation, record);
    if (record.status !== "Funded") throw new FakeEscrowError("NotFunded");
    return record;
  }

  private settleRecord(
    record: FakeEscrowRecord,
    status: Exclude<EscrowStatus, "Funded">,
    recipient: string,
  ): void {
    record.status = status;
    this.statuses.set(record.id, status);
    this.settlements.set(record.id, {
      escrowId: record.id,
      status,
      token: record.token,
      recipient,
      amount: record.amount,
    });
    // Reclaim storage (ADR 0013): only the status entry remains after settlement.
    this.escrows.delete(record.id);
  }

  private maybeFail(operation: FakeOperation, record?: FakeEscrowRecord): void {
    const index = this.failures.findIndex((queued) => queued.operation === operation);
    if (index < 0) return;
    const [{ failure }] = this.failures.splice(index, 1);

    if (failure.kind === "notFundedRace") {
      if (!record) throw new FakeEscrowError("NotFunded");
      const winner = failure.winner ?? (operation === "release" ? "Refunded" : "Released");
      this.settleRecord(record, winner, winner === "Released" ? record.payee : record.refundTo);
      throw new FakeEscrowError("NotFunded");
    }
    throw new FakeEscrowError(failure.kind === "timeout" ? "Timeout" : "RpcError");
  }
}
