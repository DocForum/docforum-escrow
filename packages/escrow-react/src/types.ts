// Structural views of the SDK client. Importing the SDK's *types* keeps this
// package honest without forcing a runtime dependency on the SDK build; any
// object that implements these methods works (including `EscrowClient`).
import type {
  ApproveScheduleAllowanceParams,
  CancelScheduleParams,
  ContributionRecord,
  CreateScheduleParams,
  CreateEscrowParams,
  CreateQuorumEscrowParams,
  Escrow,
  EscrowClient,
  EscrowEvent,
  EscrowEventType,
  EscrowPreconditionCode,
  EscrowSigner,
  EscrowStatus,
  PooledEscrow,
  PreparedLifecycleCall,
  RecurringSchedule,
  ReleaseOrRefundParams,
  ScheduleState,
  SettlementApprovalsParams,
  SettlementCheck,
  VestingInfo,
  VestingSchedule,
  WithdrawParams,
} from "@docforum/escrow-sdk";

export type { Escrow, EscrowSigner, EscrowStatus };
export type {
  ApproveScheduleAllowanceParams,
  CancelScheduleParams,
  ContributionRecord,
  CreateScheduleParams,
  RecurringSchedule,
  ScheduleState,
  CreateEscrowParams,
  CreateQuorumEscrowParams,
  EscrowEvent,
  EscrowEventType,
  EscrowPreconditionCode,
  PooledEscrow,
  PreparedLifecycleCall,
  ReleaseOrRefundParams,
  SettlementApprovalsParams,
  SettlementCheck,
  VestingInfo,
  VestingSchedule,
  WithdrawParams,
};

/**
 * The subset of `EscrowClient` the hooks need.
 *
 * `subscribe` stays optional so a partial client (for example a fake in
 * tests, or an older adapter) keeps working with the query and action hooks;
 * only `useEscrowEvents` needs it and reports its absence as state.
 */
export type EscrowClientLike = Pick<
  EscrowClient,
  | "getEscrow"
  | "getEscrows"
  | "getStatus"
  | "createEscrow"
  | "createQuorumEscrow"
  | "release"
  | "refund"
  | "releaseWithApprovals"
  | "refundWithApprovals"
  | "accept"
  | "cancel"
  | "topUp"
  | "contribute"
  | "claimRefund"
  | "transferPayee"
  | "extendRefundAfter"
  | "prepareLifecycleCall"
  | "signLifecycleCall"
  | "submitLifecycleCall"
  | "getPooled"
  | "getContribution"
  | "canRelease"
  | "canRefund"
  | "getSchedule"
  | "getLedgerTime"
  | "createSchedule"
  | "fundNext"
  | "cancelSchedule"
  | "approveScheduleAllowance"
  | "getVesting"
  | "withdraw"
> & {
  subscribe?: EscrowClient["subscribe"];
};

/**
 * A recurring-schedule call the contract refused for a reason the UI can
 * explain and retry, resolved as a `precondition` result:
 *
 * - `ScheduleTooEarly`: the next period is not due yet (`fund_next`);
 * - `ScheduleComplete`: every period is already funded (`fund_next`);
 * - `ScheduleCancelled`: the payer cancelled the schedule (`fund_next`, `cancel_schedule`).
 */
export type SchedulePreconditionCode = "ScheduleTooEarly" | "ScheduleComplete" | "ScheduleCancelled";

/** Result of creating a recurring schedule. */
export interface CreateScheduleResult {
  scheduleId: bigint;
  txHash: string;
}

/** Result of funding a schedule's next period: the period escrow it created. */
export interface FundNextResult {
  escrowId: bigint;
  txHash: string;
}

/** A single escrow's settlement transaction hash. */
export interface TxResult {
  txHash: string;
}

/** Result of withdrawing vested funds from a streamed escrow. */
export interface WithdrawResult {
  amount: bigint;
  txHash: string;
}

/** Result of creating an escrow. */
export interface CreateResult {
  escrowId: bigint;
  txHash: string;
}

/**
 * The structural shape of the SDK's `EscrowPreconditionError` (a client-side
 * check that refused a lifecycle call before building a transaction). The
 * hooks identify it by `name`, so no runtime import of the SDK is required.
 */
export interface EscrowPreconditionErrorInfo {
  readonly name: "EscrowPreconditionError";
  /**
   * Which rule refused the call, e.g. `AlreadyAccepted`, `InvalidNewPayee` or
   * `InvalidRefundExtension`, `NothingToWithdraw` for a stream, or, for a schedule action, the contract refusing
   * `fund_next` / `cancel_schedule` (see {@link SchedulePreconditionCode}).
   */
  readonly code: EscrowPreconditionCode | SchedulePreconditionCode | "NothingToWithdraw";
  /** The contract function the call would have invoked. */
  readonly method: string;
  readonly message: string;
}

/**
 * How much of a pooled escrow's funding round is complete:
 *
 * - `open` — before the deadline, still below the target.
 * - `funded` — the target is reached; the releaser may release at any time.
 * - `failed` — the deadline passed below the target (contributions frozen,
 *   `claimRefund` open forever), or the round already closed as refunded.
 * - `released` — the escrow settled as `Released`; the payout is final.
 */
export type PooledEscrowPhase = "open" | "funded" | "failed" | "released";
