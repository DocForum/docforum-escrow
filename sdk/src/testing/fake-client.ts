import type {
  AcceptParams,
  CancelParams,
  CreatedEscrow,
  CreateEscrowParams,
  CreatePooledQuorumEscrowParams,
  Escrow,
  EscrowStatus,
  PooledEscrow,
  ReleaseOrRefundParams,
  TopUpParams,
  TransferPayeeParams,
  UniqueCreateEscrowParams,
  UniqueCreateEscrowResult,
} from "../index.js";
import { MAX_CONDITION_REF_LENGTH, MAX_RELEASERS } from "../escrow-types.js";
import { utf8ByteLength } from "../internal.js";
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
  | "createPooledQuorumEscrow"
  | "getStatus"
  | "getEscrow"
  | "getPooled"
  | "release"
  | "refund"
  | "accept"
  | "cancel"
  | "topUp"
  | "transferPayee";

/** One queued failure for {@link FakeEscrowClient.failNext}. */
export interface FakeFailure {
  kind: FakeFailureKind;
  /** For a simulated concurrent settlement, the competing transaction's result. */
  winner?: "Released" | "Refunded" | "Cancelled";
}

/** Error codes the fake throws, mirroring the contract errors it models plus transport failures. */
export type FakeEscrowErrorCode =
  | "NotFound"
  | "InvalidAmount"
  | "Unauthorized"
  | "NotFunded"
  | "InvalidRefundAfter"
  | "InvalidFundingDeadline"
  | "InvalidThreshold"
  | "TooManyReleasers"
  | "DuplicateReleaser"
  | "ConditionRefTooLong"
  | "NotPooled"
  | "NotSupportedForPooled"
  | "AcceptanceRequired"
  | "AcceptanceNotConfigured"
  | "AlreadyAccepted"
  | "InvalidNewPayee"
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
  private readonly pooledEscrows = new Map<bigint, PooledEscrow>();
  /** `(payer, conditionRef)` → id for `unique: true` creations; survives settlement like the contract's index. */
  private readonly uniqueRefs = new Map<string, bigint>();
  private readonly failures: Array<{ operation: FakeOperation; failure: FakeFailure }> = [];
  private nextId = 0n;
  private nextTx = 0;
  private readonly clock: () => bigint;
  private readonly contractId?: string;

  /**
   * @param config - See {@link FakeEscrowClientConfig}. `clock` and `contractId`
   * are read; other keys are accepted for signature compatibility with `EscrowClient`.
   */
  constructor(config: FakeEscrowClientConfig) {
    this.clock = config.clock ?? (() => BigInt(Math.floor(Date.now() / 1000)));
    this.contractId = typeof config.contractId === "string" ? config.contractId : undefined;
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
      return { escrowId: existingId, txHash: undefined, existing: true, status: this.getRecord(existingId).status };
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

  /**
   * Records the creation and inspectable configuration of a pooled M-of-N
   * escrow. The fake intentionally does not model contributions or settlement.
   */
  async createPooledQuorumEscrow(params: CreatePooledQuorumEscrowParams): Promise<CreatedEscrow> {
    this.maybeFail("createPooledQuorumEscrow");
    if (utf8ByteLength(params.conditionRef) > MAX_CONDITION_REF_LENGTH) {
      throw new FakeEscrowError("ConditionRefTooLong");
    }
    if (params.releasers.length === 0) {
      throw new FakeEscrowError("InvalidThreshold");
    }
    if (params.releasers.length > MAX_RELEASERS) {
      throw new FakeEscrowError("TooManyReleasers");
    }
    if (new Set(params.releasers).size !== params.releasers.length) {
      throw new FakeEscrowError("DuplicateReleaser");
    }
    if (!Number.isInteger(params.threshold) || params.threshold < 1 || params.threshold > params.releasers.length) {
      throw new FakeEscrowError("InvalidThreshold");
    }
    if (params.fundingTarget <= 0n) throw new FakeEscrowError("InvalidAmount");
    if (params.fundingDeadline <= this.clock()) {
      throw new FakeEscrowError("InvalidFundingDeadline");
    }

    const creator = signerAddress(params.creator);
    const escrowId = this.nextId++;
    this.escrows.set(escrowId, {
      id: escrowId,
      payer: creator,
      payee: params.payee,
      token: params.token,
      amount: 0n,
      conditionRef: params.conditionRef,
      releasers: [...params.releasers],
      threshold: params.threshold,
      notifyPayee: false,
      refundTo: creator,
      requiresAcceptance: false,
      status: "Funded",
    });
    this.pooledEscrows.set(escrowId, {
      fundingTarget: params.fundingTarget,
      fundingDeadline: params.fundingDeadline,
    });
    return { escrowId, txHash: `fake-tx-${++this.nextTx}` };
  }

  /** Status of an escrow; throws `NotFound` for an unknown id. */
  async getStatus(escrowId: bigint): Promise<EscrowStatus> {
    this.maybeFail("getStatus");
    return this.getRecord(escrowId).status;
  }

  /** Full escrow record; throws `NotFound` for an unknown id. */
  async getEscrow(escrowId: bigint): Promise<Escrow> {
    this.maybeFail("getEscrow");
    const { id: _id, ...record } = this.getRecord(escrowId);
    return { ...record };
  }

  /** Pooled creation settings; throws `NotPooled` for a non-pooled escrow. */
  async getPooled(escrowId: bigint): Promise<PooledEscrow> {
    this.maybeFail("getPooled");
    const pooled = this.pooledEscrows.get(escrowId);
    if (!pooled) throw new FakeEscrowError("NotPooled");
    return { ...pooled };
  }

  /** Release to the payee; only a releaser may, and only while `Funded`. */
  async release(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.getRecord(params.escrowId);
    this.maybeFail("release", record);
    this.requireFunded(record);
    if (record.threshold !== 1 || !record.releasers.includes(signerAddress(params.caller))) {
      throw new FakeEscrowError("Unauthorized");
    }
    if (record.requiresAcceptance && record.acceptedAt === undefined) {
      throw new FakeEscrowError("AcceptanceRequired");
    }
    record.status = "Released";
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /** Refund the payer; a releaser may at any time, anyone once `refundAfter` has passed. */
  async refund(params: ReleaseOrRefundParams): Promise<{ txHash: string }> {
    const record = this.getRecord(params.escrowId);
    this.maybeFail("refund", record);
    this.requireFunded(record);
    const caller = signerAddress(params.caller);
    const timeoutPassed = record.refundAfter !== undefined && this.clock() >= record.refundAfter;
    if (!record.releasers.includes(caller) && !timeoutPassed) {
      throw new FakeEscrowError("Unauthorized");
    }
    record.status = "Refunded";
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Record the payee's one-time acceptance on a `Funded` escrow configured with
   * `requiresAcceptance`. Sets `acceptedAt` from the fake clock.
   */
  async accept(params: AcceptParams): Promise<{ txHash: string }> {
    const record = this.getRecord(params.escrowId);
    this.maybeFail("accept", record);
    if (signerAddress(params.payee) !== record.payee) {
      throw new FakeEscrowError("Unauthorized");
    }
    this.requireFunded(record);
    if (!record.requiresAcceptance) {
      throw new FakeEscrowError("AcceptanceNotConfigured");
    }
    if (record.acceptedAt !== undefined) {
      throw new FakeEscrowError("AlreadyAccepted");
    }
    record.acceptedAt = this.clock();
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Cancel a `Funded` escrow configured with `requiresAcceptance` before the
   * payee accepts. Only the original payer may cancel; sets status to `Cancelled`.
   */
  async cancel(params: CancelParams): Promise<{ txHash: string }> {
    const record = this.getRecord(params.escrowId);
    this.maybeFail("cancel", record);
    if (this.pooledEscrows.has(params.escrowId)) {
      throw new FakeEscrowError("NotSupportedForPooled");
    }
    if (signerAddress(params.payer) !== record.payer) {
      throw new FakeEscrowError("Unauthorized");
    }
    this.requireFunded(record);
    if (!record.requiresAcceptance) {
      throw new FakeEscrowError("AcceptanceNotConfigured");
    }
    if (record.acceptedAt !== undefined) {
      throw new FakeEscrowError("AlreadyAccepted");
    }
    record.status = "Cancelled";
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Add a positive `amount` to a `Funded` non-pooled escrow. Only the original
   * payer may top up.
   */
  async topUp(params: TopUpParams): Promise<{ txHash: string }> {
    if (params.amount <= 0n) {
      throw new FakeEscrowError("InvalidAmount");
    }
    const record = this.getRecord(params.escrowId);
    this.maybeFail("topUp", record);
    if (this.pooledEscrows.has(params.escrowId)) {
      throw new FakeEscrowError("NotSupportedForPooled");
    }
    if (signerAddress(params.payer) !== record.payer) {
      throw new FakeEscrowError("Unauthorized");
    }
    this.requireFunded(record);
    record.amount += params.amount;
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  /**
   * Reassign payout rights on a `Funded` escrow to `newPayee`. Only the current
   * payee may call it; `newPayee` must not be the payer or the contract id.
   * Resets `notifyPayee` to `false`, matching the contract.
   */
  async transferPayee(params: TransferPayeeParams): Promise<{ txHash: string }> {
    const record = this.getRecord(params.escrowId);
    this.maybeFail("transferPayee", record);
    if (signerAddress(params.currentPayee) !== record.payee) {
      throw new FakeEscrowError("Unauthorized");
    }
    this.requireFunded(record);
    if (
      params.newPayee === record.payer ||
      (this.contractId !== undefined && params.newPayee === this.contractId)
    ) {
      throw new FakeEscrowError("InvalidNewPayee");
    }
    record.payee = params.newPayee;
    record.notifyPayee = false;
    return { txHash: `fake-tx-${++this.nextTx}` };
  }

  private getRecord(escrowId: bigint): FakeEscrowRecord {
    const record = this.escrows.get(escrowId);
    if (!record) throw new FakeEscrowError("NotFound");
    return record;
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
      throw new FakeEscrowError("NotFunded");
    }
    throw new FakeEscrowError(failure.kind === "timeout" ? "Timeout" : "RpcError");
  }
}
