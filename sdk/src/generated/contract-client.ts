import { Buffer } from "buffer";
import { Address } from "@stellar/stellar-sdk";
import {
  AssembledTransaction,
  Client as ContractClient,
  ClientOptions as ContractClientOptions,
  MethodOptions,
  Result,
  Spec as ContractSpec,
} from "@stellar/stellar-sdk/contract";
import type {
  u32,
  i32,
  u64,
  i64,
  u128,
  i128,
  u256,
  i256,
  Option,
  Timepoint,
  Duration,
} from "@stellar/stellar-sdk/contract";
export * from "@stellar/stellar-sdk";
export * as contract from "@stellar/stellar-sdk/contract";
export * as rpc from "@stellar/stellar-sdk/rpc";

if (typeof window !== "undefined") {
  //@ts-ignore Buffer exists
  window.Buffer = window.Buffer || Buffer;
}






export interface TokenCap {
  max_amount: i128;
  token: string;
}




export interface CreateItem {
  amount: i128;
  condition_ref: string;
  payee: string;
  refund_after: Option<u64>;
  releaser: string;
  token: string;
}


export interface EscrowData {
  accepted_at: Option<u64>;
  amount: i128;
  attester: Option<Buffer>;
  condition_ref: string;
  fee_bps: Option<u32>;
  fee_recipient: Option<string>;
  notify_payee: boolean;
  payee: string;
  payees: Array<PayeeShare>;
  payer: string;
  refund_after: Option<u64>;
  refund_to: string;
  release_not_before: Option<u64>;
  releasers: Array<string>;
  requires_acceptance: boolean;
  spender: Option<string>;
  status: EscrowStatus;
  threshold: u32;
  token: string;
}


export interface PayeeShare {
  basis_points: u32;
  payee: string;
}


export interface PooledData {
  funding_deadline: u64;
  funding_target: i128;
  release_deadline: Option<u64>;
}


export interface VestingInfo {
  claimable_amount: i128;
  schedule: VestingSchedule;
  total_amount: i128;
  vested_amount: i128;
  withdrawn_amount: i128;
}


export interface Contribution {
  amount: i128;
  refunded: boolean;
}

export type EscrowStatus = {tag: "Funded", values: void} | {tag: "Released", values: void} | {tag: "Refunded", values: void} | {tag: "Cancelled", values: void} | {tag: "PartiallyReleased", values: void};

export type SettleAction = {tag: "Release", values: void} | {tag: "Refund", values: void};


/**
 * Options for `create_escrow_with_options` (issue #292).
 */
export interface EscrowOptions {
  /**
 * Fee bps (at most `MAX_FEE_BPS`); pair with `fee_recipient`.
 */
fee_bps: Option<u32>;
  /**
 * Fee recipient; pair with `fee_bps`.
 */
fee_recipient: Option<string>;
  /**
 * Call the payee release hook.
 */
notify_payee: boolean;
  /**
 * Refund deadline (unix seconds).
 */
refund_after: Option<u64>;
  /**
 * Refund destination; defaults to payer.
 */
refund_to: Option<string>;
  /**
 * Earliest release (unix seconds).
 */
release_not_before: Option<u64>;
  /**
 * Settlers; `threshold` must authorize.
 */
releasers: Array<string>;
  /**
 * Require payee acceptance.
 */
requires_acceptance: boolean;
  /**
 * Approvals required from `releasers`.
 */
threshold: u32;
}



export interface VestingSchedule {
  cliff: Option<u64>;
  end: u64;
  start: u64;
}


export interface MilestoneTranche {
  amount: i128;
  released: boolean;
}


export interface RecurringSchedule {
  amount: i128;
  cancelled: boolean;
  condition_ref: string;
  next_due: u64;
  payee: string;
  payer: string;
  period_seconds: u64;
  periods_funded: u32;
  refund_after_seconds: Option<u64>;
  releaser: string;
  token: string;
  total_periods: u32;
}


export const Errors = {
  1: {message:"NotFound"},
  2: {message:"InvalidAmount"},
  3: {message:"Unauthorized"},
  4: {message:"NotFunded"},
  /**
   * `refund_after` was not strictly in the future at creation — see
   * docs/adr/0004: a deadline that has already passed would let
   * anyone refund the escrow before the releaser could ever act.
   */
  5: {message:"InvalidRefundAfter"},
  /**
   * The contract's token balance didn't rise by exactly `amount`
   * across `create_escrow`'s transfer (a lying or short-delivering
   * token) — see docs/threat-model.md T5.
   */
  6: {message:"BalanceMismatch"},
  /**
   * `condition_ref` exceeded the maximum allowed length (currently
   * 64 bytes) — see docs/threat-model.md T10 and ROADMAP.md Phase E5.
   * Bounded to keep storage and event costs predictable; reject at
   * creation so no on-chain storage is wasted on an oversized ref.
   */
  7: {message:"ConditionRefTooLong"},
  /**
   * `token` is not in the immutable deploy-time allowlist.
   */
  8: {message:"DisallowedToken"},
  /**
   * The opted-in payee callback returned an error or could not be
   * invoked. The release transaction (including its transfer) rolls back.
   */
  9: {message:"CallbackFailed"},
  /**
   * `new_payee` is invalid: it is either the contract's own address
   * or the payer's address. The contract address can never sign to
   * accept a payout; the payer is excluded so a payer cannot redirect
   * the release destination to themselves via a colluding payee.
   */
  37: {message:"InvalidNewPayee"},
  12: {message:"Overflow"},
  /**
   * The releaser set is empty, or `threshold` is 0 or larger than the
   * number of releasers — see docs/adr/0007.
   */
  13: {message:"InvalidThreshold"},
  /**
   * More than `MAX_RELEASERS` (10) addresses were supplied at creation.
   */
  14: {message:"TooManyReleasers"},
  /**
   * Fewer distinct approvals were supplied than the escrow's threshold,
   * or a single releaser tried to settle a quorum escrow through the
   * single-caller entry point.
   */
  15: {message:"ThresholdNotMet"},
  /**
   * The same address appeared twice in one approval list. Duplicates
   * never count twice toward the threshold.
   */
  16: {message:"DuplicateApprover"},
  /**
   * The same address appeared twice in the releaser set at creation.
   */
  17: {message:"DuplicateReleaser"},
  18: {message:"AcceptanceRequired"},
  19: {message:"AcceptanceNotConfigured"},
  20: {message:"AlreadyAccepted"},
  /**
   * The new releaser cannot be the escrow contract or payee.
   */
  24: {message:"InvalidReleaser"},
  /**
   * `refund_to` was the escrow contract's own address — funds sent
   * there on refund could never be moved again (docs/adr/0009).
   */
  21: {message:"InvalidRefundTo"},
  /**
   * The configured release time is in the past or after the refund time.
   */
  22: {message:"InvalidReleaseNotBefore"},
  /**
   * Release was attempted before the configured time.
   */
  23: {message:"ReleaseTooEarly"},
  /**
   * A batch call was passed more than `MAX_BATCH_SIZE` items — see
   * docs/adr/0012. Callers must chunk. Appended at the end so existing
   * discriminants keep their on-chain values.
   */
  25: {message:"BatchTooLarge"},
  /**
   * `contribute`/`claim_refund`/`get_contribution` on a non-pooled
   * escrow, or `get_pooled` on a non-pooled/unknown id — see
   * docs/adr/0011.
   */
  26: {message:"NotPooled"},
  /**
   * A contribution arrived after the pooled escrow's funding deadline.
   * Late contributions can never be accepted: the round's outcome
   * (release vs per-contributor refunds) is fixed at the deadline.
   */
  27: {message:"FundingDeadlinePassed"},
  /**
   * A contribution would push the pooled total past the funding target
   * (overfunding is rejected, not accepted), the target is already met,
   * or a refund was claimed on a fully funded pooled escrow.
   */
  28: {message:"FundingTargetReached"},
  /**
   * `release` on a pooled escrow whose funded total is below the
   * funding target — partial funding is never releasable.
   */
  29: {message:"FundingIncomplete"},
  /**
   * `claim_refund` before the funding deadline passed on a round that
   * is still (or now fully) funded. Claims open only for a failed round.
   */
  30: {message:"RefundNotOpen"},
  /**
   * The same contributor tried to claim a refund twice.
   */
  31: {message:"AlreadyRefunded"},
  /**
   * `claim_refund` by an address with no recorded contribution.
   */
  32: {message:"NoContribution"},
  /**
   * `refund`/`refund_with_approvals`/`cancel`/`top_up` on a pooled
   * escrow: pushing the whole pooled total to one address would violate
   * per-contributor accounting. Pooled refunds are pull-based
   * (`claim_refund`); pooled funding is `contribute`-only.
   */
  33: {message:"NotSupportedForPooled"},
  /**
   * The funding deadline was not strictly in the future at creation.
   */
  34: {message:"InvalidFundingDeadline"},
  /**
   * A split settlement amount is outside the escrowed range.
   */
  52: {message:"InvalidSettlementAmount"},
  /**
   * `settle` on a streamed (vesting) or multi-payee split escrow: those
   * have their own settlement rules, so use `release`/`refund`.
   */
  53: {message:"SettlementNotSupported"},
  /**
   * The optional protocol fee was misconfigured at creation: `bps`
   * above [`MAX_FEE_BPS`] (10 %), a recipient equal to the escrow
   * contract itself, or an amount that would overflow the fee math —
   * see docs/adr/0010.
   */
  35: {message:"InvalidFee"},
  41: {message:"InvalidPayeeList"},
  42: {message:"TooManyPayees"},
  43: {message:"DuplicatePayee"},
  44: {message:"InvalidBasisPoints"},
  45: {message:"SplitAmountOverflow"},
  /**
   * The contract's token balance is below the requested stream payout.
   */
  47: {message:"PoolInsufficient"},
  /**
   * `withdraw`/`get_vesting` on an escrow without a schedule.
   */
  48: {message:"NotStreamed"},
  /**
   * Invalid start/end order or cliff outside the schedule bounds.
   */
  49: {message:"InvalidVestingSchedule"},
  /**
   * No vested amount is left to withdraw.
   */
  50: {message:"NothingToWithdraw"},
  /**
   * Streams have a fixed total; `top_up` is rejected.
   */
  51: {message:"StreamTopUpUnsupported"},
  /**
   * The refund deadline is absent, already elapsed, or the replacement
   * deadline is not strictly later than the current one (issue #41).
   */
  46: {message:"InvalidRefundExtension"},
  /**
   * An outbound release transfer failed; the funded escrow remains
   * retryable and may still use its refund path.
   */
  36: {message:"Undeliverable"},
  /**
   * A deposit path was called while the emergency pause is on — see
   * docs/adr/0011.
   */
  38: {message:"Paused"},
  /**
   * `pause` on an already-paused contract. The transition did not
   * happen, so no event is emitted.
   */
  39: {message:"AlreadyPaused"},
  /**
   * `unpause` on a running contract. The transition did not happen, so
   * no event is emitted.
   */
  40: {message:"NotPaused"},
  /**
   * `release_with_attestation` was called on an escrow with no
   * `attester` configured (Phase E5, issue #42).
   */
  54: {message:"AttesterNotConfigured"},
  /**
   * `fund_next` before the next period is due (issue #115).
   */
  55: {message:"ScheduleTooEarly"},
  /**
   * `fund_next` after every period was funded (issue #115).
   */
  56: {message:"ScheduleComplete"},
  /**
   * `fund_next` or a second `cancel_schedule` on a cancelled schedule
   * (issue #115).
   */
  57: {message:"ScheduleCancelled"},
  /**
   * The payer's allowance for this contract is below one period's
   * amount — or has expired, which reads as zero (issue #115).
   */
  58: {message:"AllowanceExhausted"},
  /**
   * A schedule with a zero period or zero total periods (issue #115).
   */
  59: {message:"InvalidSchedule"},
  /**
   * A uniqueness-enabled creation used an already-indexed pair. Use
   * `get_unique_escrow` to recover the original escrow id.
   */
  60: {message:"DuplicateConditionRef"},
  /**
   * The release deadline was not strictly after the funding deadline at creation (issue #288).
   */
  61: {message:"InvalidReleaseDeadline"},
  /**
   * `release_milestone` or `get_milestones` called on an escrow without a milestone schedule (issue #21).
   */
  2100: {message:"NotMilestone"},
  /**
   * Milestone schedule is empty, exceeds `MAX_MILESTONES`, has a non-positive tranche, overflows, or does not sum to `amount` (issue #21).
   */
  2101: {message:"InvalidMilestoneSchedule"},
  /**
   * Milestone tranche index is out of bounds (issue #21).
   */
  2102: {message:"InvalidMilestoneIndex"},
  /**
   * The requested milestone tranche was already released (issue #21).
   */
  2103: {message:"MilestoneAlreadyReleased"},
  /**
   * Milestone escrows have a fixed schedule total; `top_up` is rejected (issue #21).
   */
  2104: {message:"MilestoneTopUpUnsupported"},
  /**
   * The escrow can't be migrated: it isn't `Funded`, its terms are invalid,
   * or it is pooled, streamed or milestone-based (issue #117).
   */
  11700: {message:"MigrationNotAllowed"},
  /**
   * This deployment doesn't trust the source contract (issue #117).
   */
  11701: {message:"MigrationInvalidSource"},
  /**
   * `transfer_payee` was called on a split escrow. Its payout shares are
   * fixed at creation, so there is no single claim to reassign (issue #45).
   */
  4501: {message:"SplitPayeeTransferUnsupported"},
  /**
   * A deposit path would leave the escrow above the deploy-time per-token
   * maximum amount (issue #56, provisional code; maintainers assign the
   * final code).
   */
  5600: {message:"TokenCapExceeded"}
}


export interface Client {
  /**
   * Construct and simulate a get_milestones transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_milestones: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<MilestoneTranche>>>>

  /**
   * Construct and simulate a release_milestone transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  release_milestone: ({escrow_id, index, caller}: {escrow_id: u64, index: u32, caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_milestone_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_milestone_escrow: ({payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps, milestones}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, fee_recipient: Option<string>, fee_bps: Option<u32>, milestones: Array<i128>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a release_with_attestation transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Releases the escrow on a signed attestation from its stored
   * attester. Anyone may submit it — the signature is the authority,
   * so no address authorizes this call. The escrow must be `Funded`
   * and have an attester; a pooled escrow must be fully funded, like
   * `release`. Settles exactly like `release` (fees, callback,
   * record reclaim), so the attestation cannot be used twice.
   * 
   * Deliberately **not** gated by the emergency pause (docs/adr/0011):
   * funds must always be able to leave an existing escrow.
   */
  release_with_attestation: ({escrow_id, signature}: {escrow_id: u64, signature: Buffer}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_escrow_with_attester transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Same as `create_escrow`, but the escrow also records an optional
   * `attester`: an ed25519 public key that may release it later with a
   * signed off-chain attestation (`release_with_attestation`). `None`
   * means no attestation path exists, exactly as before this change.
   * The stored releaser is unchanged and can still release as normal.
   */
  create_escrow_with_attester: ({payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, attester}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, attester: Option<Buffer>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a transfer_payee transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Lets the current `payee` reassign future payout rights to a new
   * address. Only the current `payee` may authorise this — no one
   * else (not the payer, not the releaser) can redirect where a
   * release will go (see invariant I1 and docs/threat-model.md).
   * 
   * Restrictions:
   * - Only while the escrow is `Funded` (no effect after release or
   * refund; the transfer is a payout-claim reassignment, not an
   * undo of a settlement).
   * - Only single-payee escrows: split shares are fixed (docs/adr/0014).
   * - `new_payee` may not be the contract's own address (it can never
   * sign to claim funds) or the `payer`'s address (preventing a
   * payer from using a colluding payee to redirect the escrow to
   * themselves).
   * 
   * This helps a payee who is *rotating* their wallet — it does NOT
   * help a payee who has already *lost* their key and can no longer
   * sign: they cannot authorise this call. Key loss is an operational
   * risk the payee must mitigate off-chain before it happens.
   * 
   * Emits a `pay_xfer` event with `(escrow_id, old_payee, new_payee)`.
   */
  transfer_payee: ({escrow_id, current_payee, new_payee}: {escrow_id: u64, current_payee: string, new_payee: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a cancel transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  cancel: ({escrow_id, payer}: {escrow_id: u64, payer: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refund transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  refund: ({escrow_id, caller}: {escrow_id: u64, caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a release transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  release: ({escrow_id, caller}: {escrow_id: u64, caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a settle_many transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  settle_many: ({caller, ops}: {caller: string, ops: Array<readonly [u64, SettleAction]>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Result<void>>>>>

  /**
   * Construct and simulate a refund_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  refund_with_approvals: ({escrow_id, approvers}: {escrow_id: u64, approvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a release_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  release_with_approvals: ({escrow_id, approvers}: {escrow_id: u64, approvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a extend_refund_after transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves an active refund deadline later with the payer's and the
   * single releaser's consent. Quorum escrows use their threshold path.
   */
  extend_refund_after: ({escrow_id, new_deadline}: {escrow_id: u64, new_deadline: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a version transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Semantic version of this contract interface and behavior.
   * Build provenance is available separately in the WASM contract
   * metadata (`git_sha` and `soroban_sdk_version`).
   */
  version: (options?: MethodOptions) => Promise<AssembledTransaction<string>>

  /**
   * Construct and simulate a get_token_caps transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: the immutable per-token amount caps fixed at deployment
   * (issue #56). An empty list means no token is capped; a token absent
   * from a non-empty list is also uncapped. Like the allowlist, there is
   * no setter, so one read answers the question for the deployment's
   * lifetime.
   */
  get_token_caps: (options?: MethodOptions) => Promise<AssembledTransaction<Array<TokenCap>>>

  /**
   * Construct and simulate a get_allowed_tokens transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: the immutable token allowlist fixed at deployment
   * (issue #299). An **empty** list means any token is accepted — the
   * legacy behavior. Integrators should verify this on-chain instead of
   * trusting deployment notes: there is no setter, so one read answers
   * the question for the lifetime of the instance.
   * 
   * Total by design: an instance whose allowlist key is absent returns
   * an empty list rather than trapping. This WASM cannot reach that
   * state (the constructor always writes the key), but a future
   * migration or a differently-initialised instance can.
   */
  get_allowed_tokens: (options?: MethodOptions) => Promise<AssembledTransaction<Array<string>>>

  /**
   * Construct and simulate a pause transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Blocks new deposits (`create_escrow` and its variants,
   * `create_pooled_escrow`, `top_up` and `contribute`) until `unpause`
   * is called. Callable only by the custodian
   * set at deployment, which must sign this call (docs/adr/0011). Emits
   * a `Paused` event carrying that address.
   * 
   * Deliberately has no effect on money already escrowed: `release`,
   * `refund`, the timeout refund and `claim_refund` do not read the
   * flag, so a pause can never lock existing funds. Errors
   * `AlreadyPaused` if the contract is already paused.
   */
  pause: ({caller}: {caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a unpause transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Re-opens new deposits. Same auth as `pause` — only the custodian
   * set at deployment. Emits an `Unpaused` event. Errors `NotPaused` if
   * the contract isn't paused.
   * 
   * Unpausing is not timelocked on purpose (docs/adr/0011): it restores
   * normal operation and cannot touch a single escrow, so delaying it
   * would only delay recovery.
   */
  unpause: ({caller}: {caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a is_paused transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: is the emergency pause currently blocking new deposits?
   * Says nothing about existing escrows — `release`/`refund` work either
   * way (docs/adr/0011).
   */
  is_paused: (options?: MethodOptions) => Promise<AssembledTransaction<boolean>>

  /**
   * Construct and simulate a get_pause_admin transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: the custodian address that may `pause`/`unpause`, so
   * integrators can verify who holds the role without trusting docs
   * (docs/adr/0011). `None` only for an instance deployed without a
   * constructor, which this contract's WASM does not allow.
   */
  get_pause_admin: (options?: MethodOptions) => Promise<AssembledTransaction<Option<string>>>

  /**
   * Construct and simulate a accept transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Records the payee's acceptance for an opted-in funded escrow.
   */
  accept: ({escrow_id, payee}: {escrow_id: u64, payee: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_escrow: ({payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, fee_recipient: Option<string>, fee_bps: Option<u32>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrows transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Atomic batch version of `create_escrow` (at most `MAX_BATCH_SIZE`
   * items; docs/adr/0012). `payer` authorizes once for the whole call.
   */
  create_escrows: ({payer, items}: {payer: string, items: Array<CreateItem>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<u64>>>>

  /**
   * Construct and simulate a create_escrow_from transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an escrow funded from `payer` via SEP-41 `transfer_from` under
   * `payer`'s allowance to `spender` (issue #116). Requires `spender` auth
   * only (`payer` does not sign). `spender` is recorded for transparency
   * only and confers no release or refund rights. Refunds always go to
   * `payer`: the payer signs nothing here, so there is no `refund_to`.
   */
  create_escrow_from: ({spender, payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, fee_recipient, fee_bps}: {spender: string, payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, fee_recipient: Option<string>, fee_bps: Option<u32>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_split_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an escrow that releases directly to up to eight unique
   * recipients (shares positive, totalling 10,000 bps; rounding dust to
   * the final recipient). Refunds use `refund_to`.
   */
  create_split_escrow: ({payer, payees, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps}: {payer: string, payees: Array<PayeeShare>, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, fee_recipient: Option<string>, fee_bps: Option<u32>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_streamed_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates a fixed-total escrow with a linear vesting schedule.
   */
  create_streamed_escrow: ({payer, payee, token, amount, condition_ref, releaser, refund_after, schedule}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, schedule: VestingSchedule}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrow_release_time transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates a single-releaser escrow with an optional earliest release time.
   * Release is allowed at the configured timestamp. Accepts the same
   * optional `fee_recipient`/`fee_bps` pair as `create_escrow`
   * (docs/adr/0010).
   */
  create_escrow_release_time: ({payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, release_not_before, fee_recipient, fee_bps}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, release_not_before: Option<u64>, fee_recipient: Option<string>, fee_bps: Option<u32>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrow_with_options transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an escrow from `EscrowOptions` (issue #292).
   */
  create_escrow_with_options: ({payer, payee, token, amount, condition_ref, opts}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, opts: EscrowOptions}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrow_with_releasers transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Same as `create_escrow`, with an immutable M-of-N `releasers` set and
   * `threshold` (docs/adr/0007; 1..=10 unique releasers).
   */
  create_escrow_with_releasers: ({payer, payee, token, amount, condition_ref, releasers, threshold, refund_after, notify_payee, refund_to}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releasers: Array<string>, threshold: u32, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrow_with_acceptance transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an escrow with an opt-in payee acceptance gate. Existing
   * integrations can keep using `create_escrow`, which defaults this off.
   */
  create_escrow_with_acceptance: ({payer, payee, token, amount, condition_ref, releaser, refund_after, requires_acceptance, refund_to}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, requires_acceptance: boolean, refund_to: Option<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_escrow_with_uniqueness transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates an escrow with optional on-chain idempotency for the
   * `(payer, condition_ref)` pair. When `unique_ref` is true, a duplicate
   * returns `DuplicateConditionRef`; call `get_unique_escrow` to recover
   * the original id. Existing `create_escrow` callers remain unchanged.
   */
  create_escrow_with_uniqueness: ({payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps, unique_ref}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after: Option<u64>, notify_payee: boolean, refund_to: Option<string>, fee_recipient: Option<string>, fee_bps: Option<u32>, unique_ref: boolean}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a solvency transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  solvency: ({token}: {token: string}, options?: MethodOptions) => Promise<AssembledTransaction<readonly [i128, i128]>>

  /**
   * Construct and simulate a contribute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  contribute: ({escrow_id, payer, amount}: {escrow_id: u64, payer: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_pooled transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_pooled: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<PooledData>>>

  /**
   * Construct and simulate a claim_refund transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  claim_refund: ({escrow_id, contributor}: {escrow_id: u64, contributor: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_contribution transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  get_contribution: ({escrow_id, contributor}: {escrow_id: u64, contributor: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Option<Contribution>>>>

  /**
   * Construct and simulate a close_failed_round transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  close_failed_round: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_pooled_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_pooled_escrow: ({creator, payee, token, funding_target, condition_ref, releaser, funding_deadline}: {creator: string, payee: string, token: string, funding_target: i128, condition_ref: string, releaser: string, funding_deadline: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_pooled_quorum_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_pooled_quorum_escrow: ({creator, payee, token, funding_target, condition_ref, releasers, threshold, funding_deadline}: {creator: string, payee: string, token: string, funding_target: i128, condition_ref: string, releasers: Array<string>, threshold: u32, funding_deadline: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_pooled_release_deadline transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   */
  create_pooled_release_deadline: ({creator, payee, token, funding_target, condition_ref, releaser, funding_deadline, release_deadline}: {creator: string, payee: string, token: string, funding_target: i128, condition_ref: string, releaser: string, funding_deadline: u64, release_deadline: Option<u64>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a settle transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pays `payee_amount` of a funded escrow to its payee and returns the rest
   * to its refund destination (`refund_to`, the payer unless set at creation).
   * A single releaser authorizes the split; quorum escrows must use the
   * approval path. Applies the same release-time and acceptance gates as
   * `release`, so a split can never bypass them. `payee_amount` is gross:
   * a protocol fee, if set, comes out of the payee's share only and the
   * refunded part is never charged (docs/adr/0010). Streamed and
   * multi-payee escrows answer `SettlementNotSupported`.
   */
  settle: ({escrow_id, caller, payee_amount}: {escrow_id: u64, caller: string, payee_amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a top_up transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Adds funds to a funded escrow without changing its parties or id.
   * Only its original payer may authorize the transfer.
   */
  top_up: ({escrow_id, payer, amount}: {escrow_id: u64, payer: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only accessor for a `Funded` escrow's stored `EscrowData`
   * (including `spender`, recorded for transparency only with no release
   * or refund rights). Returns `NotFound` for unknown or settled ids.
   */
  get_escrow: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<EscrowData>>>

  /**
   * Construct and simulate a get_status transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only status query. Reads the lightweight `Status` entry, which
   * outlives the full record: a settled escrow keeps answering after its
   * record is reclaimed (docs/adr/0013), so `NotFound` means exactly one
   * thing: this id was never created.
   */
  get_status: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<EscrowStatus>>>

  /**
   * Construct and simulate a get_escrows transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Reads up to `MAX_GET_ESCROWS` funded escrow records in one call.
   * Unknown ids and settled ids whose full records were reclaimed return
   * `None`; use `get_status` or `get_statuses` for a settled id's terminal
   * status. The over-cap case returns `BatchTooLarge` before any persistent
   * read.
   */
  get_escrows: ({ids}: {ids: Array<u64>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Option<EscrowData>>>>>

  /**
   * Construct and simulate a get_statuses transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Reads up to `MAX_GET_STATUSES` escrow statuses in one call, in input
   * order. Reads only `DataKey::Status`, so settled escrows whose full
   * records were reclaimed (docs/adr/0013) still return their terminal
   * status, while `None` means the id was never created. Duplicate ids are
   * allowed and answered at each position. The over-cap case returns
   * `BatchTooLarge` before any persistent read.
   */
  get_statuses: ({ids}: {ids: Array<u64>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Option<EscrowStatus>>>>>

  /**
   * Construct and simulate a next_escrow_id transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the next id that a creation entry point will assign. It is a
   * read-only view of the instance counter; an undeployed or untouched
   * contract reports zero.
   */
  next_escrow_id: (options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a get_unique_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the escrow id indexed for a uniqueness-enabled `(payer,
   * condition_ref)` pair, if one exists. The index is retained through
   * settlement and expires with its persistent storage TTL.
   */
  get_unique_escrow: ({payer, condition_ref}: {payer: string, condition_ref: string}, options?: MethodOptions) => Promise<AssembledTransaction<Option<u64>>>

  /**
   * Construct and simulate a withdraw transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Transfers vested tokens to the payee and reduces the remaining
   * escrow amount and per-token liability by the same amount.
   */
  withdraw: ({escrow_id, payee}: {escrow_id: u64, payee: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<i128>>>

  /**
   * Construct and simulate a get_vesting transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns current vested, withdrawn, and claimable amounts for a stream.
   */
  get_vesting: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<VestingInfo>>>

  /**
   * Construct and simulate a export_to transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves one ordinary funded escrow to a trusted newer deployment.
   * 
   * The payer and the sole releaser both authorize this operation. The
   * receiver calls `import_from` on the destination, which transfers the
   * exact token balance and stores the same escrow terms. Soroban makes the
   * nested call atomic: if import, transfer, or any validation fails, the
   * source escrow remains untouched.
   */
  export_to: ({escrow_id, new_contract}: {escrow_id: u64, new_contract: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a import_from transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Imports an escrow only when called by an explicitly trusted source
   * deployment. `source.require_auth()` is intentional: it prevents an
   * externally supplied source address from being used to mint a fake
   * escrow, even if a caller knows an address on the allowlist.
   */
  import_from: ({source, data}: {source: string, data: EscrowData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a export_to_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Quorum counterpart of [`export_to`]. Every releaser in `approvers`
   * authorizes the exact invocation, at least the stored threshold must be
   * present, and the payer also authorizes the migration.
   */
  export_to_with_approvals: ({escrow_id, new_contract, approvers}: {escrow_id: u64, new_contract: string, approvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a configure_migration_sources transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Sets, once, the older deployments this one accepts escrows from. Only
   * the pause admin may call it, and the list can't be changed afterwards.
   * Kept out of `__constructor` so the constructor's arguments stay the same.
   */
  configure_migration_sources: ({admin, sources}: {admin: string, sources: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a fund_next transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Funds the next due period of a schedule. Anyone may call it (a
   * keeper): the payer's allowance is the authorization, so neither
   * the keeper nor the payer signs. Exactly one period is funded per
   * call — a late trigger never creates several periods at once; the
   * next period simply becomes due immediately and needs another call.
   * Returns the new period escrow's id.
   */
  fund_next: ({schedule_id}: {schedule_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a get_schedule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only accessor for a schedule's stored record.
   */
  get_schedule: ({schedule_id}: {schedule_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<RecurringSchedule>>>

  /**
   * Construct and simulate a get_schedules transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Reads up to `MAX_GET_SCHEDULES` schedule records in one call. Unknown
   * ids return `None`; the over-cap case returns `BatchTooLarge` before any
   * persistent read.
   */
  get_schedules: ({ids}: {ids: Array<u64>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Option<RecurringSchedule>>>>>

  /**
   * Construct and simulate a cancel_schedule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Cancels a schedule. Only the payer, who must authorize. Period
   * escrows already created are independent records and are unaffected.
   */
  cancel_schedule: ({schedule_id, payer}: {schedule_id: u64, payer: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_schedule transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Records a recurring funding schedule. Nothing is funded yet: the
   * payer grants the allowance separately, with the token's own
   * `approve`, up to whatever cap they choose. The first period is due
   * at `first_due`; a `first_due` already passed means the first
   * `fund_next` may run immediately. Like every deposit path, this is
   * gated by the emergency pause (docs/adr/0011).
   */
  create_schedule: ({payer, payee, token, amount, condition_ref, releaser, refund_after_seconds, period_seconds, total_periods, first_due}: {payer: string, payee: string, token: string, amount: i128, condition_ref: string, releaser: string, refund_after_seconds: Option<u64>, period_seconds: u64, total_periods: u32, first_due: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a next_schedule_id transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the next schedule id that `create_schedule` will assign. It is
   * a read-only view of the instance counter; an untouched contract
   * reports zero.
   */
  next_schedule_id: (options?: MethodOptions) => Promise<AssembledTransaction<u64>>

  /**
   * Construct and simulate a rotate_releaser transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Rotates a funded escrow's releaser. Both the current releaser and
   * payer must authorize the change; the payer's consent prevents a
   * compromised releaser from silently appointing an attacker. The
   * replacement cannot be the current releaser (a no-op rotation would
   * rewrite the same data and emit a misleading `rotate` event), the
   * contract itself, or the payee.
   */
  rotate_releaser: ({escrow_id, caller, new_releaser}: {escrow_id: u64, caller: string, new_releaser: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a rotate_releaser_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Rotates one member of an M-of-N releaser set (issue #294, ADR 0009).
   * The escrow must be `Funded`. At least `threshold` distinct members
   * of the current set must authorize this exact invocation
   * (`check_approvals`), and the stored payer must authorize too — the
   * payer's consent is the recovery guard, as in single rotation.
   * 
   * The outgoing member's approval counts toward the threshold: it is
   * still a member until the rotation lands, and excluding it would
   * make recovery impossible when only `threshold` members can sign.
   * If the payer is also a releaser, one signature satisfies both
   * roles. The set size and threshold are unchanged, so
   * `threshold <= releasers.len()` keeps holding. `old` must be a
   * current member; `new` must not already be a member, must not be
   * the contract itself, and must not be the payee. Emits the same
   * `rotate` event as single rotation, carrying old and new.
   */
  rotate_releaser_with_approvals: ({escrow_id, approvers, old_releaser, new_releaser}: {escrow_id: u64, approvers: Array<string>, old_releaser: string, new_releaser: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

}
export class Client extends ContractClient {
  static async deploy<T = Client>(
        /** Constructor/Initialization Args for the contract's `__constructor` method */
        {allowed_tokens, pause_admin, token_caps}: {allowed_tokens: Array<string>, pause_admin: string, token_caps: Array<TokenCap>},
    /** Options for initializing a Client as well as for calling a method, with extras specific to deploying. */
    options: MethodOptions &
      Omit<ContractClientOptions, "contractId"> & {
        /** The hash of the Wasm blob, which must already be installed on-chain. */
        wasmHash: Buffer | string;
        /** Salt used to generate the contract's ID. Passed through to {@link Operation.createCustomContract}. Default: random. */
        salt?: Buffer | Uint8Array;
        /** The format used to decode `wasmHash`, if it's provided as a string. */
        format?: "hex" | "base64";
      }
  ): Promise<AssembledTransaction<T>> {
    return ContractClient.deploy({allowed_tokens, pause_admin, token_caps}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAAAAAAAOZ2V0X21pbGVzdG9uZXMAAAAAAAEAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAABAAAD6QAAA+oAAAfQAAAAEE1pbGVzdG9uZVRyYW5jaGUAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAARcmVsZWFzZV9taWxlc3RvbmUAAAAAAAADAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVpbmRleAAAAAAAAAQAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAAXY3JlYXRlX21pbGVzdG9uZV9lc2Nyb3cAAAAADAAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAMbm90aWZ5X3BheWVlAAAAAQAAAAAAAAAJcmVmdW5kX3RvAAAAAAAD6AAAABMAAAAAAAAADWZlZV9yZWNpcGllbnQAAAAAAAPoAAAAEwAAAAAAAAAHZmVlX2JwcwAAAAPoAAAABAAAAAAAAAAKbWlsZXN0b25lcwAAAAAD6gAAAAsAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAe9SZWxlYXNlcyB0aGUgZXNjcm93IG9uIGEgc2lnbmVkIGF0dGVzdGF0aW9uIGZyb20gaXRzIHN0b3JlZAphdHRlc3Rlci4gQW55b25lIG1heSBzdWJtaXQgaXQg4oCUIHRoZSBzaWduYXR1cmUgaXMgdGhlIGF1dGhvcml0eSwKc28gbm8gYWRkcmVzcyBhdXRob3JpemVzIHRoaXMgY2FsbC4gVGhlIGVzY3JvdyBtdXN0IGJlIGBGdW5kZWRgCmFuZCBoYXZlIGFuIGF0dGVzdGVyOyBhIHBvb2xlZCBlc2Nyb3cgbXVzdCBiZSBmdWxseSBmdW5kZWQsIGxpa2UKYHJlbGVhc2VgLiBTZXR0bGVzIGV4YWN0bHkgbGlrZSBgcmVsZWFzZWAgKGZlZXMsIGNhbGxiYWNrLApyZWNvcmQgcmVjbGFpbSksIHNvIHRoZSBhdHRlc3RhdGlvbiBjYW5ub3QgYmUgdXNlZCB0d2ljZS4KCkRlbGliZXJhdGVseSAqKm5vdCoqIGdhdGVkIGJ5IHRoZSBlbWVyZ2VuY3kgcGF1c2UgKGRvY3MvYWRyLzAwMTEpOgpmdW5kcyBtdXN0IGFsd2F5cyBiZSBhYmxlIHRvIGxlYXZlIGFuIGV4aXN0aW5nIGVzY3Jvdy4AAAAAGHJlbGVhc2Vfd2l0aF9hdHRlc3RhdGlvbgAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAACXNpZ25hdHVyZQAAAAAAA+4AAABAAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAUhTYW1lIGFzIGBjcmVhdGVfZXNjcm93YCwgYnV0IHRoZSBlc2Nyb3cgYWxzbyByZWNvcmRzIGFuIG9wdGlvbmFsCmBhdHRlc3RlcmA6IGFuIGVkMjU1MTkgcHVibGljIGtleSB0aGF0IG1heSByZWxlYXNlIGl0IGxhdGVyIHdpdGggYQpzaWduZWQgb2ZmLWNoYWluIGF0dGVzdGF0aW9uIChgcmVsZWFzZV93aXRoX2F0dGVzdGF0aW9uYCkuIGBOb25lYAptZWFucyBubyBhdHRlc3RhdGlvbiBwYXRoIGV4aXN0cywgZXhhY3RseSBhcyBiZWZvcmUgdGhpcyBjaGFuZ2UuClRoZSBzdG9yZWQgcmVsZWFzZXIgaXMgdW5jaGFuZ2VkIGFuZCBjYW4gc3RpbGwgcmVsZWFzZSBhcyBub3JtYWwuAAAAG2NyZWF0ZV9lc2Nyb3dfd2l0aF9hdHRlc3RlcgAAAAAKAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAADHJlZnVuZF9hZnRlcgAAA+gAAAAGAAAAAAAAAAxub3RpZnlfcGF5ZWUAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAAAAAAIYXR0ZXN0ZXIAAAPoAAAD7gAAACAAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAA+pMZXRzIHRoZSBjdXJyZW50IGBwYXllZWAgcmVhc3NpZ24gZnV0dXJlIHBheW91dCByaWdodHMgdG8gYSBuZXcKYWRkcmVzcy4gT25seSB0aGUgY3VycmVudCBgcGF5ZWVgIG1heSBhdXRob3Jpc2UgdGhpcyDigJQgbm8gb25lCmVsc2UgKG5vdCB0aGUgcGF5ZXIsIG5vdCB0aGUgcmVsZWFzZXIpIGNhbiByZWRpcmVjdCB3aGVyZSBhCnJlbGVhc2Ugd2lsbCBnbyAoc2VlIGludmFyaWFudCBJMSBhbmQgZG9jcy90aHJlYXQtbW9kZWwubWQpLgoKUmVzdHJpY3Rpb25zOgotIE9ubHkgd2hpbGUgdGhlIGVzY3JvdyBpcyBgRnVuZGVkYCAobm8gZWZmZWN0IGFmdGVyIHJlbGVhc2Ugb3IKcmVmdW5kOyB0aGUgdHJhbnNmZXIgaXMgYSBwYXlvdXQtY2xhaW0gcmVhc3NpZ25tZW50LCBub3QgYW4KdW5kbyBvZiBhIHNldHRsZW1lbnQpLgotIE9ubHkgc2luZ2xlLXBheWVlIGVzY3Jvd3M6IHNwbGl0IHNoYXJlcyBhcmUgZml4ZWQgKGRvY3MvYWRyLzAwMTQpLgotIGBuZXdfcGF5ZWVgIG1heSBub3QgYmUgdGhlIGNvbnRyYWN0J3Mgb3duIGFkZHJlc3MgKGl0IGNhbiBuZXZlcgpzaWduIHRvIGNsYWltIGZ1bmRzKSBvciB0aGUgYHBheWVyYCdzIGFkZHJlc3MgKHByZXZlbnRpbmcgYQpwYXllciBmcm9tIHVzaW5nIGEgY29sbHVkaW5nIHBheWVlIHRvIHJlZGlyZWN0IHRoZSBlc2Nyb3cgdG8KdGhlbXNlbHZlcykuCgpUaGlzIGhlbHBzIGEgcGF5ZWUgd2hvIGlzICpyb3RhdGluZyogdGhlaXIgd2FsbGV0IOKAlCBpdCBkb2VzIE5PVApoZWxwIGEgcGF5ZWUgd2hvIGhhcyBhbHJlYWR5ICpsb3N0KiB0aGVpciBrZXkgYW5kIGNhbiBubyBsb25nZXIKc2lnbjogdGhleSBjYW5ub3QgYXV0aG9yaXNlIHRoaXMgY2FsbC4gS2V5IGxvc3MgaXMgYW4gb3BlcmF0aW9uYWwKcmlzayB0aGUgcGF5ZWUgbXVzdCBtaXRpZ2F0ZSBvZmYtY2hhaW4gYmVmb3JlIGl0IGhhcHBlbnMuCgpFbWl0cyBhIGBwYXlfeGZlcmAgZXZlbnQgd2l0aCBgKGVzY3Jvd19pZCwgb2xkX3BheWVlLCBuZXdfcGF5ZWUpYC4AAAAAAA50cmFuc2Zlcl9wYXllZQAAAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAANY3VycmVudF9wYXllZQAAAAAAABMAAAAAAAAACW5ld19wYXllZQAAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAGY2FuY2VsAAAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllcgAAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAGcmVmdW5kAAAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAZjYWxsZXIAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAHcmVsZWFzZQAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAZjYWxsZXIAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAALc2V0dGxlX21hbnkAAAAAAgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAANvcHMAAAAD6gAAA+0AAAACAAAABgAAB9AAAAAMU2V0dGxlQWN0aW9uAAAAAQAAA+kAAAPqAAAD6QAAAAIAAAfQAAAABUVycm9yAAAAAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAVcmVmdW5kX3dpdGhfYXBwcm92YWxzAAAAAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAWcmVsZWFzZV93aXRoX2FwcHJvdmFscwAAAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAIJNb3ZlcyBhbiBhY3RpdmUgcmVmdW5kIGRlYWRsaW5lIGxhdGVyIHdpdGggdGhlIHBheWVyJ3MgYW5kIHRoZQpzaW5nbGUgcmVsZWFzZXIncyBjb25zZW50LiBRdW9ydW0gZXNjcm93cyB1c2UgdGhlaXIgdGhyZXNob2xkIHBhdGguAAAAAAATZXh0ZW5kX3JlZnVuZF9hZnRlcgAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAxuZXdfZGVhZGxpbmUAAAAGAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAKdTZW1hbnRpYyB2ZXJzaW9uIG9mIHRoaXMgY29udHJhY3QgaW50ZXJmYWNlIGFuZCBiZWhhdmlvci4KQnVpbGQgcHJvdmVuYW5jZSBpcyBhdmFpbGFibGUgc2VwYXJhdGVseSBpbiB0aGUgV0FTTSBjb250cmFjdAptZXRhZGF0YSAoYGdpdF9zaGFgIGFuZCBgc29yb2Jhbl9zZGtfdmVyc2lvbmApLgAAAAAHdmVyc2lvbgAAAAAAAAAAAQAAABA=",
        "AAAAAAAAAj5TZXRzIHRoZSBpbW11dGFibGUgdG9rZW4gYWxsb3dsaXN0IGF0IGRlcGxveW1lbnQuIEFuIGVtcHR5IGxpc3QKcHJlc2VydmVzIHRoZSBsZWdhY3kgYmVoYXZpb3IgYW5kIGFsbG93cyBhbnkgdG9rZW4gYWRkcmVzcy4KCkFsc28gc3RvcmVzIHRoZSBzaW5nbGUgYWRkcmVzcyBwZXJtaXR0ZWQgdG8gYHBhdXNlYC9gdW5wYXVzZWAKKGRvY3MvYWRyLzAwMTEpLiBUaGVyZSBpcyBubyBzZXR0ZXIsIHNvIHRoZSBjdXN0b2RpYW4gY2Fubm90IGJlCmNoYW5nZWQgYWZ0ZXIgZGVwbG95bWVudCDigJQgYSBuZXcgY3VzdG9kaWFuIG1lYW5zIGEgbmV3IGRlcGxveW1lbnQuCk5vIGF1dGggaXMgcmVxdWlyZWQgaGVyZTogdGhlIGNvbnN0cnVjdG9yIHJ1bnMgYXMgcGFydCBvZiBkZXBsb3lpbmcKdGhlIGluc3RhbmNlLCBiZWZvcmUgYW55IGNhbGxlciBleGlzdHMuCgpUaGUgY3VzdG9kaWFuIGlzIGRlbGliZXJhdGVseSB3ZWFrOiBpdHMgb25seSBwb3dlciBpcyB0byByZWZ1c2UKKipuZXcqKiBkZXBvc2l0cy4gSXQgY2Fubm90IHJlbGVhc2UsIHJlZnVuZCwgZWRpdCBhbiBlc2Nyb3csIG9yCnVwZ3JhZGUgYW55dGhpbmcuAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAMAAAAAAAAADmFsbG93ZWRfdG9rZW5zAAAAAAPqAAAAEwAAAAAAAAALcGF1c2VfYWRtaW4AAAAAEwAAAAAAAAAKdG9rZW5fY2FwcwAAAAAD6gAAB9AAAAAIVG9rZW5DYXAAAAAA",
        "AAAAAAAAARZSZWFkLW9ubHk6IHRoZSBpbW11dGFibGUgcGVyLXRva2VuIGFtb3VudCBjYXBzIGZpeGVkIGF0IGRlcGxveW1lbnQKKGlzc3VlICM1NikuIEFuIGVtcHR5IGxpc3QgbWVhbnMgbm8gdG9rZW4gaXMgY2FwcGVkOyBhIHRva2VuIGFic2VudApmcm9tIGEgbm9uLWVtcHR5IGxpc3QgaXMgYWxzbyB1bmNhcHBlZC4gTGlrZSB0aGUgYWxsb3dsaXN0LCB0aGVyZSBpcwpubyBzZXR0ZXIsIHNvIG9uZSByZWFkIGFuc3dlcnMgdGhlIHF1ZXN0aW9uIGZvciB0aGUgZGVwbG95bWVudCdzCmxpZmV0aW1lLgAAAAAADmdldF90b2tlbl9jYXBzAAAAAAAAAAAAAQAAA+oAAAfQAAAACFRva2VuQ2Fw",
        "AAAAAAAAAitSZWFkLW9ubHk6IHRoZSBpbW11dGFibGUgdG9rZW4gYWxsb3dsaXN0IGZpeGVkIGF0IGRlcGxveW1lbnQKKGlzc3VlICMyOTkpLiBBbiAqKmVtcHR5KiogbGlzdCBtZWFucyBhbnkgdG9rZW4gaXMgYWNjZXB0ZWQg4oCUIHRoZQpsZWdhY3kgYmVoYXZpb3IuIEludGVncmF0b3JzIHNob3VsZCB2ZXJpZnkgdGhpcyBvbi1jaGFpbiBpbnN0ZWFkIG9mCnRydXN0aW5nIGRlcGxveW1lbnQgbm90ZXM6IHRoZXJlIGlzIG5vIHNldHRlciwgc28gb25lIHJlYWQgYW5zd2Vycwp0aGUgcXVlc3Rpb24gZm9yIHRoZSBsaWZldGltZSBvZiB0aGUgaW5zdGFuY2UuCgpUb3RhbCBieSBkZXNpZ246IGFuIGluc3RhbmNlIHdob3NlIGFsbG93bGlzdCBrZXkgaXMgYWJzZW50IHJldHVybnMKYW4gZW1wdHkgbGlzdCByYXRoZXIgdGhhbiB0cmFwcGluZy4gVGhpcyBXQVNNIGNhbm5vdCByZWFjaCB0aGF0CnN0YXRlICh0aGUgY29uc3RydWN0b3IgYWx3YXlzIHdyaXRlcyB0aGUga2V5KSwgYnV0IGEgZnV0dXJlCm1pZ3JhdGlvbiBvciBhIGRpZmZlcmVudGx5LWluaXRpYWxpc2VkIGluc3RhbmNlIGNhbi4AAAAAEmdldF9hbGxvd2VkX3Rva2VucwAAAAAAAAAAAAEAAAPqAAAAEw==",
        "AAAAAAAAAftCbG9ja3MgbmV3IGRlcG9zaXRzIChgY3JlYXRlX2VzY3Jvd2AgYW5kIGl0cyB2YXJpYW50cywKYGNyZWF0ZV9wb29sZWRfZXNjcm93YCwgYHRvcF91cGAgYW5kIGBjb250cmlidXRlYCkgdW50aWwgYHVucGF1c2VgCmlzIGNhbGxlZC4gQ2FsbGFibGUgb25seSBieSB0aGUgY3VzdG9kaWFuCnNldCBhdCBkZXBsb3ltZW50LCB3aGljaCBtdXN0IHNpZ24gdGhpcyBjYWxsIChkb2NzL2Fkci8wMDExKS4gRW1pdHMKYSBgUGF1c2VkYCBldmVudCBjYXJyeWluZyB0aGF0IGFkZHJlc3MuCgpEZWxpYmVyYXRlbHkgaGFzIG5vIGVmZmVjdCBvbiBtb25leSBhbHJlYWR5IGVzY3Jvd2VkOiBgcmVsZWFzZWAsCmByZWZ1bmRgLCB0aGUgdGltZW91dCByZWZ1bmQgYW5kIGBjbGFpbV9yZWZ1bmRgIGRvIG5vdCByZWFkIHRoZQpmbGFnLCBzbyBhIHBhdXNlIGNhbiBuZXZlciBsb2NrIGV4aXN0aW5nIGZ1bmRzLiBFcnJvcnMKYEFscmVhZHlQYXVzZWRgIGlmIHRoZSBjb250cmFjdCBpcyBhbHJlYWR5IHBhdXNlZC4AAAAABXBhdXNlAAAAAAAAAQAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAUNSZS1vcGVucyBuZXcgZGVwb3NpdHMuIFNhbWUgYXV0aCBhcyBgcGF1c2VgIOKAlCBvbmx5IHRoZSBjdXN0b2RpYW4Kc2V0IGF0IGRlcGxveW1lbnQuIEVtaXRzIGFuIGBVbnBhdXNlZGAgZXZlbnQuIEVycm9ycyBgTm90UGF1c2VkYCBpZgp0aGUgY29udHJhY3QgaXNuJ3QgcGF1c2VkLgoKVW5wYXVzaW5nIGlzIG5vdCB0aW1lbG9ja2VkIG9uIHB1cnBvc2UgKGRvY3MvYWRyLzAwMTEpOiBpdCByZXN0b3Jlcwpub3JtYWwgb3BlcmF0aW9uIGFuZCBjYW5ub3QgdG91Y2ggYSBzaW5nbGUgZXNjcm93LCBzbyBkZWxheWluZyBpdAp3b3VsZCBvbmx5IGRlbGF5IHJlY292ZXJ5LgAAAAAHdW5wYXVzZQAAAAABAAAAAAAAAAZjYWxsZXIAAAAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAJ5SZWFkLW9ubHk6IGlzIHRoZSBlbWVyZ2VuY3kgcGF1c2UgY3VycmVudGx5IGJsb2NraW5nIG5ldyBkZXBvc2l0cz8KU2F5cyBub3RoaW5nIGFib3V0IGV4aXN0aW5nIGVzY3Jvd3Mg4oCUIGByZWxlYXNlYC9gcmVmdW5kYCB3b3JrIGVpdGhlcgp3YXkgKGRvY3MvYWRyLzAwMTEpLgAAAAAACWlzX3BhdXNlZAAAAAAAAAAAAAABAAAAAQ==",
        "AAAAAAAAAPdSZWFkLW9ubHk6IHRoZSBjdXN0b2RpYW4gYWRkcmVzcyB0aGF0IG1heSBgcGF1c2VgL2B1bnBhdXNlYCwgc28KaW50ZWdyYXRvcnMgY2FuIHZlcmlmeSB3aG8gaG9sZHMgdGhlIHJvbGUgd2l0aG91dCB0cnVzdGluZyBkb2NzCihkb2NzL2Fkci8wMDExKS4gYE5vbmVgIG9ubHkgZm9yIGFuIGluc3RhbmNlIGRlcGxveWVkIHdpdGhvdXQgYQpjb25zdHJ1Y3Rvciwgd2hpY2ggdGhpcyBjb250cmFjdCdzIFdBU00gZG9lcyBub3QgYWxsb3cuAAAAAA9nZXRfcGF1c2VfYWRtaW4AAAAAAAAAAAEAAAPoAAAAEw==",
        "AAAABQAAAAAAAAAAAAAABlBhdXNlZAAAAAAAAQAAAAZwYXVzZWQAAAAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAC",
        "AAAAAQAAAAAAAAAAAAAACFRva2VuQ2FwAAAAAgAAAAAAAAAKbWF4X2Ftb3VudAAAAAAACwAAAAAAAAAFdG9rZW4AAAAAAAAT",
        "AAAABQAAAAAAAAAAAAAACFVucGF1c2VkAAAAAQAAAAh1bnBhdXNlZAAAAAEAAAAAAAAABWFkbWluAAAAAAAAEwAAAAEAAAAC",
        "AAAABQAAAAAAAAAAAAAACVdpdGhkcmF3bgAAAAAAAAEAAAAJd2l0aGRyYXduAAAAAAAABAAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAAAAAAABXBheWVlAAAAAAAAEwAAAAEAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAAAAAAD3dpdGhkcmF3bl90b3RhbAAAAAALAAAAAAAAAAI=",
        "AAAAAQAAAAAAAAAAAAAACkNyZWF0ZUl0ZW0AAAAAAAYAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAAT",
        "AAAAAQAAAAAAAAAAAAAACkVzY3Jvd0RhdGEAAAAAABMAAAAAAAAAC2FjY2VwdGVkX2F0AAAAA+gAAAAGAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAACGF0dGVzdGVyAAAD6AAAA+4AAAAgAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAHZmVlX2JwcwAAAAPoAAAABAAAAAAAAAANZmVlX3JlY2lwaWVudAAAAAAAA+gAAAATAAAAAAAAAAxub3RpZnlfcGF5ZWUAAAABAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABnBheWVlcwAAAAAD6gAAB9AAAAAKUGF5ZWVTaGFyZQAAAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAADHJlZnVuZF9hZnRlcgAAA+gAAAAGAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAATAAAAAAAAABJyZWxlYXNlX25vdF9iZWZvcmUAAAAAA+gAAAAGAAAAAAAAAAlyZWxlYXNlcnMAAAAAAAPqAAAAEwAAAAAAAAATcmVxdWlyZXNfYWNjZXB0YW5jZQAAAAABAAAAAAAAAAdzcGVuZGVyAAAAA+gAAAATAAAAAAAAAAZzdGF0dXMAAAAAB9AAAAAMRXNjcm93U3RhdHVzAAAAAAAAAAl0aHJlc2hvbGQAAAAAAAAEAAAAAAAAAAV0b2tlbgAAAAAAABM=",
        "AAAAAQAAAAAAAAAAAAAAClBheWVlU2hhcmUAAAAAAAIAAAAAAAAADGJhc2lzX3BvaW50cwAAAAQAAAAAAAAABXBheWVlAAAAAAAAEw==",
        "AAAAAQAAAAAAAAAAAAAAClBvb2xlZERhdGEAAAAAAAMAAAAAAAAAEGZ1bmRpbmdfZGVhZGxpbmUAAAAGAAAAAAAAAA5mdW5kaW5nX3RhcmdldAAAAAAACwAAAAAAAAAQcmVsZWFzZV9kZWFkbGluZQAAA+gAAAAG",
        "AAAAAQAAAAAAAAAAAAAAC1Zlc3RpbmdJbmZvAAAAAAUAAAAAAAAAEGNsYWltYWJsZV9hbW91bnQAAAALAAAAAAAAAAhzY2hlZHVsZQAAB9AAAAAPVmVzdGluZ1NjaGVkdWxlAAAAAAAAAAAMdG90YWxfYW1vdW50AAAACwAAAAAAAAANdmVzdGVkX2Ftb3VudAAAAAAAAAsAAAAAAAAAEHdpdGhkcmF3bl9hbW91bnQAAAAL",
        "AAAAAQAAAAAAAAAAAAAADENvbnRyaWJ1dGlvbgAAAAIAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAIcmVmdW5kZWQAAAAB",
        "AAAAAgAAAAAAAAAAAAAADEVzY3Jvd1N0YXR1cwAAAAUAAAAAAAAAAAAAAAZGdW5kZWQAAAAAAAAAAAAAAAAACFJlbGVhc2VkAAAAAAAAAAAAAAAIUmVmdW5kZWQAAAAAAAAAAAAAAAlDYW5jZWxsZWQAAAAAAAAAAAAAAAAAABFQYXJ0aWFsbHlSZWxlYXNlZAAAAA==",
        "AAAAAgAAAAAAAAAAAAAADFNldHRsZUFjdGlvbgAAAAIAAAAAAAAAAAAAAAdSZWxlYXNlAAAAAAAAAAAAAAAABlJlZnVuZAAA",
        "AAAAAQAAADZPcHRpb25zIGZvciBgY3JlYXRlX2VzY3Jvd193aXRoX29wdGlvbnNgIChpc3N1ZSAjMjkyKS4AAAAAAAAAAAANRXNjcm93T3B0aW9ucwAAAAAAAAkAAAA7RmVlIGJwcyAoYXQgbW9zdCBgTUFYX0ZFRV9CUFNgKTsgcGFpciB3aXRoIGBmZWVfcmVjaXBpZW50YC4AAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAAjRmVlIHJlY2lwaWVudDsgcGFpciB3aXRoIGBmZWVfYnBzYC4AAAAADWZlZV9yZWNpcGllbnQAAAAAAAPoAAAAEwAAABxDYWxsIHRoZSBwYXllZSByZWxlYXNlIGhvb2suAAAADG5vdGlmeV9wYXllZQAAAAEAAAAfUmVmdW5kIGRlYWRsaW5lICh1bml4IHNlY29uZHMpLgAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAmUmVmdW5kIGRlc3RpbmF0aW9uOyBkZWZhdWx0cyB0byBwYXllci4AAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAACBFYXJsaWVzdCByZWxlYXNlICh1bml4IHNlY29uZHMpLgAAABJyZWxlYXNlX25vdF9iZWZvcmUAAAAAA+gAAAAGAAAAJVNldHRsZXJzOyBgdGhyZXNob2xkYCBtdXN0IGF1dGhvcml6ZS4AAAAAAAAJcmVsZWFzZXJzAAAAAAAD6gAAABMAAAAZUmVxdWlyZSBwYXllZSBhY2NlcHRhbmNlLgAAAAAAABNyZXF1aXJlc19hY2NlcHRhbmNlAAAAAAEAAAAkQXBwcm92YWxzIHJlcXVpcmVkIGZyb20gYHJlbGVhc2Vyc2AuAAAACXRocmVzaG9sZAAAAAAAAAQ=",
        "AAAABQAAAAAAAAAAAAAADVBheWVlUmVmdW5kZWQAAAAAAAABAAAADnBheWVlX3JlZnVuZGVkAAAAAAAEAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAQAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAQAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAQAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAI=",
        "AAAAAQAAAAAAAAAAAAAAD1Zlc3RpbmdTY2hlZHVsZQAAAAADAAAAAAAAAAVjbGlmZgAAAAAAA+gAAAAGAAAAAAAAAANlbmQAAAAABgAAAAAAAAAFc3RhcnQAAAAAAAAG",
        "AAAAAQAAAAAAAAAAAAAAEE1pbGVzdG9uZVRyYW5jaGUAAAACAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAACHJlbGVhc2VkAAAAAQ==",
        "AAAAAQAAAAAAAAAAAAAAEVJlY3VycmluZ1NjaGVkdWxlAAAAAAAADAAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAAljYW5jZWxsZWQAAAAAAAABAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIbmV4dF9kdWUAAAAGAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAOcGVyaW9kX3NlY29uZHMAAAAAAAYAAAAAAAAADnBlcmlvZHNfZnVuZGVkAAAAAAAEAAAAAAAAABRyZWZ1bmRfYWZ0ZXJfc2Vjb25kcwAAA+gAAAAGAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAANdG90YWxfcGVyaW9kcwAAAAAAAAQ=",
        "AAAABQAAAAAAAAAAAAAAEU1pbGVzdG9uZVJlbGVhc2VkAAAAAAAAAQAAABJtaWxlc3RvbmVfcmVsZWFzZWQAAAAAAAQAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAABAAAAAAAAAAVpbmRleAAAAAAAAAQAAAABAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAAAAAAlyZW1haW5pbmcAAAAAAAALAAAAAAAAAAI=",
        "AAAAAAAAAD1SZWNvcmRzIHRoZSBwYXllZSdzIGFjY2VwdGFuY2UgZm9yIGFuIG9wdGVkLWluIGZ1bmRlZCBlc2Nyb3cuAAAAAAAABmFjY2VwdAAAAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAANY3JlYXRlX2VzY3JvdwAAAAAAAAsAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAAAAAA1mZWVfcmVjaXBpZW50AAAAAAAD6AAAABMAAAAAAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAIRBdG9taWMgYmF0Y2ggdmVyc2lvbiBvZiBgY3JlYXRlX2VzY3Jvd2AgKGF0IG1vc3QgYE1BWF9CQVRDSF9TSVpFYAppdGVtczsgZG9jcy9hZHIvMDAxMikuIGBwYXllcmAgYXV0aG9yaXplcyBvbmNlIGZvciB0aGUgd2hvbGUgY2FsbC4AAAAOY3JlYXRlX2VzY3Jvd3MAAAAAAAIAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFaXRlbXMAAAAAAAPqAAAH0AAAAApDcmVhdGVJdGVtAAAAAAABAAAD6QAAA+oAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAVhDcmVhdGVzIGFuIGVzY3JvdyBmdW5kZWQgZnJvbSBgcGF5ZXJgIHZpYSBTRVAtNDEgYHRyYW5zZmVyX2Zyb21gIHVuZGVyCmBwYXllcmAncyBhbGxvd2FuY2UgdG8gYHNwZW5kZXJgIChpc3N1ZSAjMTE2KS4gUmVxdWlyZXMgYHNwZW5kZXJgIGF1dGgKb25seSAoYHBheWVyYCBkb2VzIG5vdCBzaWduKS4gYHNwZW5kZXJgIGlzIHJlY29yZGVkIGZvciB0cmFuc3BhcmVuY3kKb25seSBhbmQgY29uZmVycyBubyByZWxlYXNlIG9yIHJlZnVuZCByaWdodHMuIFJlZnVuZHMgYWx3YXlzIGdvIHRvCmBwYXllcmA6IHRoZSBwYXllciBzaWducyBub3RoaW5nIGhlcmUsIHNvIHRoZXJlIGlzIG5vIGByZWZ1bmRfdG9gLgAAABJjcmVhdGVfZXNjcm93X2Zyb20AAAAAAAsAAAAAAAAAB3NwZW5kZXIAAAAAEwAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAMbm90aWZ5X3BheWVlAAAAAQAAAAAAAAANZmVlX3JlY2lwaWVudAAAAAAAA+gAAAATAAAAAAAAAAdmZWVfYnBzAAAAA+gAAAAEAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAALFDcmVhdGVzIGFuIGVzY3JvdyB0aGF0IHJlbGVhc2VzIGRpcmVjdGx5IHRvIHVwIHRvIGVpZ2h0IHVuaXF1ZQpyZWNpcGllbnRzIChzaGFyZXMgcG9zaXRpdmUsIHRvdGFsbGluZyAxMCwwMDAgYnBzOyByb3VuZGluZyBkdXN0IHRvCnRoZSBmaW5hbCByZWNpcGllbnQpLiBSZWZ1bmRzIHVzZSBgcmVmdW5kX3RvYC4AAAAAAAATY3JlYXRlX3NwbGl0X2VzY3JvdwAAAAALAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABnBheWVlcwAAAAAD6gAAB9AAAAAKUGF5ZWVTaGFyZQAAAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAAAAAA1mZWVfcmVjaXBpZW50AAAAAAAD6AAAABMAAAAAAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAADxDcmVhdGVzIGEgZml4ZWQtdG90YWwgZXNjcm93IHdpdGggYSBsaW5lYXIgdmVzdGluZyBzY2hlZHVsZS4AAAAWY3JlYXRlX3N0cmVhbWVkX2VzY3JvdwAAAAAACAAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAIc2NoZWR1bGUAAAfQAAAAD1Zlc3RpbmdTY2hlZHVsZQAAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAANVDcmVhdGVzIGEgc2luZ2xlLXJlbGVhc2VyIGVzY3JvdyB3aXRoIGFuIG9wdGlvbmFsIGVhcmxpZXN0IHJlbGVhc2UgdGltZS4KUmVsZWFzZSBpcyBhbGxvd2VkIGF0IHRoZSBjb25maWd1cmVkIHRpbWVzdGFtcC4gQWNjZXB0cyB0aGUgc2FtZQpvcHRpb25hbCBgZmVlX3JlY2lwaWVudGAvYGZlZV9icHNgIHBhaXIgYXMgYGNyZWF0ZV9lc2Nyb3dgCihkb2NzL2Fkci8wMDEwKS4AAAAAAAAaY3JlYXRlX2VzY3Jvd19yZWxlYXNlX3RpbWUAAAAAAAwAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAAAAABJyZWxlYXNlX25vdF9iZWZvcmUAAAAAA+gAAAAGAAAAAAAAAA1mZWVfcmVjaXBpZW50AAAAAAAD6AAAABMAAAAAAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAADRDcmVhdGVzIGFuIGVzY3JvdyBmcm9tIGBFc2Nyb3dPcHRpb25zYCAoaXNzdWUgIzI5MikuAAAAGmNyZWF0ZV9lc2Nyb3dfd2l0aF9vcHRpb25zAAAAAAAGAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAARvcHRzAAAH0AAAAA1Fc2Nyb3dPcHRpb25zAAAAAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAHtTYW1lIGFzIGBjcmVhdGVfZXNjcm93YCwgd2l0aCBhbiBpbW11dGFibGUgTS1vZi1OIGByZWxlYXNlcnNgIHNldCBhbmQKYHRocmVzaG9sZGAgKGRvY3MvYWRyLzAwMDc7IDEuLj0xMCB1bmlxdWUgcmVsZWFzZXJzKS4AAAAAHGNyZWF0ZV9lc2Nyb3dfd2l0aF9yZWxlYXNlcnMAAAAKAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAlyZWxlYXNlcnMAAAAAAAPqAAAAEwAAAAAAAAAJdGhyZXNob2xkAAAAAAAABAAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAIZDcmVhdGVzIGFuIGVzY3JvdyB3aXRoIGFuIG9wdC1pbiBwYXllZSBhY2NlcHRhbmNlIGdhdGUuIEV4aXN0aW5nCmludGVncmF0aW9ucyBjYW4ga2VlcCB1c2luZyBgY3JlYXRlX2VzY3Jvd2AsIHdoaWNoIGRlZmF1bHRzIHRoaXMgb2ZmLgAAAAAAHWNyZWF0ZV9lc2Nyb3dfd2l0aF9hY2NlcHRhbmNlAAAAAAAACQAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAATcmVxdWlyZXNfYWNjZXB0YW5jZQAAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAEAAAPpAAAABgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAQtDcmVhdGVzIGFuIGVzY3JvdyB3aXRoIG9wdGlvbmFsIG9uLWNoYWluIGlkZW1wb3RlbmN5IGZvciB0aGUKYChwYXllciwgY29uZGl0aW9uX3JlZilgIHBhaXIuIFdoZW4gYHVuaXF1ZV9yZWZgIGlzIHRydWUsIGEgZHVwbGljYXRlCnJldHVybnMgYER1cGxpY2F0ZUNvbmRpdGlvblJlZmA7IGNhbGwgYGdldF91bmlxdWVfZXNjcm93YCB0byByZWNvdmVyCnRoZSBvcmlnaW5hbCBpZC4gRXhpc3RpbmcgYGNyZWF0ZV9lc2Nyb3dgIGNhbGxlcnMgcmVtYWluIHVuY2hhbmdlZC4AAAAAHWNyZWF0ZV9lc2Nyb3dfd2l0aF91bmlxdWVuZXNzAAAAAAAADAAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAMbm90aWZ5X3BheWVlAAAAAQAAAAAAAAAJcmVmdW5kX3RvAAAAAAAD6AAAABMAAAAAAAAADWZlZV9yZWNpcGllbnQAAAAAAAPoAAAAEwAAAAAAAAAHZmVlX2JwcwAAAAPoAAAABAAAAAAAAAAKdW5pcXVlX3JlZgAAAAAAAQAAAAEAAAPpAAAABgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAARAAAAAAAAAAITm90Rm91bmQAAAABAAAAAAAAAA1JbnZhbGlkQW1vdW50AAAAAAAAAgAAAAAAAAAMVW5hdXRob3JpemVkAAAAAwAAAAAAAAAJTm90RnVuZGVkAAAAAAAABAAAALpgcmVmdW5kX2FmdGVyYCB3YXMgbm90IHN0cmljdGx5IGluIHRoZSBmdXR1cmUgYXQgY3JlYXRpb24g4oCUIHNlZQpkb2NzL2Fkci8wMDA0OiBhIGRlYWRsaW5lIHRoYXQgaGFzIGFscmVhZHkgcGFzc2VkIHdvdWxkIGxldAphbnlvbmUgcmVmdW5kIHRoZSBlc2Nyb3cgYmVmb3JlIHRoZSByZWxlYXNlciBjb3VsZCBldmVyIGFjdC4AAAAAABJJbnZhbGlkUmVmdW5kQWZ0ZXIAAAAAAAUAAACjVGhlIGNvbnRyYWN0J3MgdG9rZW4gYmFsYW5jZSBkaWRuJ3QgcmlzZSBieSBleGFjdGx5IGBhbW91bnRgCmFjcm9zcyBgY3JlYXRlX2VzY3Jvd2AncyB0cmFuc2ZlciAoYSBseWluZyBvciBzaG9ydC1kZWxpdmVyaW5nCnRva2VuKSDigJQgc2VlIGRvY3MvdGhyZWF0LW1vZGVsLm1kIFQ1LgAAAAAPQmFsYW5jZU1pc21hdGNoAAAAAAYAAAEAYGNvbmRpdGlvbl9yZWZgIGV4Y2VlZGVkIHRoZSBtYXhpbXVtIGFsbG93ZWQgbGVuZ3RoIChjdXJyZW50bHkKNjQgYnl0ZXMpIOKAlCBzZWUgZG9jcy90aHJlYXQtbW9kZWwubWQgVDEwIGFuZCBST0FETUFQLm1kIFBoYXNlIEU1LgpCb3VuZGVkIHRvIGtlZXAgc3RvcmFnZSBhbmQgZXZlbnQgY29zdHMgcHJlZGljdGFibGU7IHJlamVjdCBhdApjcmVhdGlvbiBzbyBubyBvbi1jaGFpbiBzdG9yYWdlIGlzIHdhc3RlZCBvbiBhbiBvdmVyc2l6ZWQgcmVmLgAAABNDb25kaXRpb25SZWZUb29Mb25nAAAAAAcAAAA2YHRva2VuYCBpcyBub3QgaW4gdGhlIGltbXV0YWJsZSBkZXBsb3ktdGltZSBhbGxvd2xpc3QuAAAAAAAPRGlzYWxsb3dlZFRva2VuAAAAAAgAAACDVGhlIG9wdGVkLWluIHBheWVlIGNhbGxiYWNrIHJldHVybmVkIGFuIGVycm9yIG9yIGNvdWxkIG5vdCBiZQppbnZva2VkLiBUaGUgcmVsZWFzZSB0cmFuc2FjdGlvbiAoaW5jbHVkaW5nIGl0cyB0cmFuc2Zlcikgcm9sbHMgYmFjay4AAAAADkNhbGxiYWNrRmFpbGVkAAAAAAAJAAAA/WBuZXdfcGF5ZWVgIGlzIGludmFsaWQ6IGl0IGlzIGVpdGhlciB0aGUgY29udHJhY3QncyBvd24gYWRkcmVzcwpvciB0aGUgcGF5ZXIncyBhZGRyZXNzLiBUaGUgY29udHJhY3QgYWRkcmVzcyBjYW4gbmV2ZXIgc2lnbiB0bwphY2NlcHQgYSBwYXlvdXQ7IHRoZSBwYXllciBpcyBleGNsdWRlZCBzbyBhIHBheWVyIGNhbm5vdCByZWRpcmVjdAp0aGUgcmVsZWFzZSBkZXN0aW5hdGlvbiB0byB0aGVtc2VsdmVzIHZpYSBhIGNvbGx1ZGluZyBwYXllZS4AAAAAAAAPSW52YWxpZE5ld1BheWVlAAAAACUAAAAAAAAACE92ZXJmbG93AAAADAAAAGxUaGUgcmVsZWFzZXIgc2V0IGlzIGVtcHR5LCBvciBgdGhyZXNob2xkYCBpcyAwIG9yIGxhcmdlciB0aGFuIHRoZQpudW1iZXIgb2YgcmVsZWFzZXJzIOKAlCBzZWUgZG9jcy9hZHIvMDAwNy4AAAAQSW52YWxpZFRocmVzaG9sZAAAAA0AAABDTW9yZSB0aGFuIGBNQVhfUkVMRUFTRVJTYCAoMTApIGFkZHJlc3NlcyB3ZXJlIHN1cHBsaWVkIGF0IGNyZWF0aW9uLgAAAAAQVG9vTWFueVJlbGVhc2VycwAAAA4AAACfRmV3ZXIgZGlzdGluY3QgYXBwcm92YWxzIHdlcmUgc3VwcGxpZWQgdGhhbiB0aGUgZXNjcm93J3MgdGhyZXNob2xkLApvciBhIHNpbmdsZSByZWxlYXNlciB0cmllZCB0byBzZXR0bGUgYSBxdW9ydW0gZXNjcm93IHRocm91Z2ggdGhlCnNpbmdsZS1jYWxsZXIgZW50cnkgcG9pbnQuAAAAAA9UaHJlc2hvbGROb3RNZXQAAAAADwAAAGhUaGUgc2FtZSBhZGRyZXNzIGFwcGVhcmVkIHR3aWNlIGluIG9uZSBhcHByb3ZhbCBsaXN0LiBEdXBsaWNhdGVzCm5ldmVyIGNvdW50IHR3aWNlIHRvd2FyZCB0aGUgdGhyZXNob2xkLgAAABFEdXBsaWNhdGVBcHByb3ZlcgAAAAAAABAAAABAVGhlIHNhbWUgYWRkcmVzcyBhcHBlYXJlZCB0d2ljZSBpbiB0aGUgcmVsZWFzZXIgc2V0IGF0IGNyZWF0aW9uLgAAABFEdXBsaWNhdGVSZWxlYXNlcgAAAAAAABEAAAAAAAAAEkFjY2VwdGFuY2VSZXF1aXJlZAAAAAAAEgAAAAAAAAAXQWNjZXB0YW5jZU5vdENvbmZpZ3VyZWQAAAAAEwAAAAAAAAAPQWxyZWFkeUFjY2VwdGVkAAAAABQAAAA4VGhlIG5ldyByZWxlYXNlciBjYW5ub3QgYmUgdGhlIGVzY3JvdyBjb250cmFjdCBvciBwYXllZS4AAAAPSW52YWxpZFJlbGVhc2VyAAAAABgAAAB8YHJlZnVuZF90b2Agd2FzIHRoZSBlc2Nyb3cgY29udHJhY3QncyBvd24gYWRkcmVzcyDigJQgZnVuZHMgc2VudAp0aGVyZSBvbiByZWZ1bmQgY291bGQgbmV2ZXIgYmUgbW92ZWQgYWdhaW4gKGRvY3MvYWRyLzAwMDkpLgAAAA9JbnZhbGlkUmVmdW5kVG8AAAAAFQAAAERUaGUgY29uZmlndXJlZCByZWxlYXNlIHRpbWUgaXMgaW4gdGhlIHBhc3Qgb3IgYWZ0ZXIgdGhlIHJlZnVuZCB0aW1lLgAAABdJbnZhbGlkUmVsZWFzZU5vdEJlZm9yZQAAAAAWAAAAMVJlbGVhc2Ugd2FzIGF0dGVtcHRlZCBiZWZvcmUgdGhlIGNvbmZpZ3VyZWQgdGltZS4AAAAAAAAPUmVsZWFzZVRvb0Vhcmx5AAAAABcAAACtQSBiYXRjaCBjYWxsIHdhcyBwYXNzZWQgbW9yZSB0aGFuIGBNQVhfQkFUQ0hfU0laRWAgaXRlbXMg4oCUIHNlZQpkb2NzL2Fkci8wMDEyLiBDYWxsZXJzIG11c3QgY2h1bmsuIEFwcGVuZGVkIGF0IHRoZSBlbmQgc28gZXhpc3RpbmcKZGlzY3JpbWluYW50cyBrZWVwIHRoZWlyIG9uLWNoYWluIHZhbHVlcy4AAAAAAAANQmF0Y2hUb29MYXJnZQAAAAAAABkAAACIYGNvbnRyaWJ1dGVgL2BjbGFpbV9yZWZ1bmRgL2BnZXRfY29udHJpYnV0aW9uYCBvbiBhIG5vbi1wb29sZWQKZXNjcm93LCBvciBgZ2V0X3Bvb2xlZGAgb24gYSBub24tcG9vbGVkL3Vua25vd24gaWQg4oCUIHNlZQpkb2NzL2Fkci8wMDExLgAAAAlOb3RQb29sZWQAAAAAAAAaAAAAv0EgY29udHJpYnV0aW9uIGFycml2ZWQgYWZ0ZXIgdGhlIHBvb2xlZCBlc2Nyb3cncyBmdW5kaW5nIGRlYWRsaW5lLgpMYXRlIGNvbnRyaWJ1dGlvbnMgY2FuIG5ldmVyIGJlIGFjY2VwdGVkOiB0aGUgcm91bmQncyBvdXRjb21lCihyZWxlYXNlIHZzIHBlci1jb250cmlidXRvciByZWZ1bmRzKSBpcyBmaXhlZCBhdCB0aGUgZGVhZGxpbmUuAAAAABVGdW5kaW5nRGVhZGxpbmVQYXNzZWQAAAAAAAAbAAAAv0EgY29udHJpYnV0aW9uIHdvdWxkIHB1c2ggdGhlIHBvb2xlZCB0b3RhbCBwYXN0IHRoZSBmdW5kaW5nIHRhcmdldAoob3ZlcmZ1bmRpbmcgaXMgcmVqZWN0ZWQsIG5vdCBhY2NlcHRlZCksIHRoZSB0YXJnZXQgaXMgYWxyZWFkeSBtZXQsCm9yIGEgcmVmdW5kIHdhcyBjbGFpbWVkIG9uIGEgZnVsbHkgZnVuZGVkIHBvb2xlZCBlc2Nyb3cuAAAAABRGdW5kaW5nVGFyZ2V0UmVhY2hlZAAAABwAAAB0YHJlbGVhc2VgIG9uIGEgcG9vbGVkIGVzY3JvdyB3aG9zZSBmdW5kZWQgdG90YWwgaXMgYmVsb3cgdGhlCmZ1bmRpbmcgdGFyZ2V0IOKAlCBwYXJ0aWFsIGZ1bmRpbmcgaXMgbmV2ZXIgcmVsZWFzYWJsZS4AAAARRnVuZGluZ0luY29tcGxldGUAAAAAAAAdAAAAhmBjbGFpbV9yZWZ1bmRgIGJlZm9yZSB0aGUgZnVuZGluZyBkZWFkbGluZSBwYXNzZWQgb24gYSByb3VuZCB0aGF0CmlzIHN0aWxsIChvciBub3cgZnVsbHkpIGZ1bmRlZC4gQ2xhaW1zIG9wZW4gb25seSBmb3IgYSBmYWlsZWQgcm91bmQuAAAAAAANUmVmdW5kTm90T3BlbgAAAAAAAB4AAAAzVGhlIHNhbWUgY29udHJpYnV0b3IgdHJpZWQgdG8gY2xhaW0gYSByZWZ1bmQgdHdpY2UuAAAAAA9BbHJlYWR5UmVmdW5kZWQAAAAAHwAAADtgY2xhaW1fcmVmdW5kYCBieSBhbiBhZGRyZXNzIHdpdGggbm8gcmVjb3JkZWQgY29udHJpYnV0aW9uLgAAAAAOTm9Db250cmlidXRpb24AAAAAACAAAADzYHJlZnVuZGAvYHJlZnVuZF93aXRoX2FwcHJvdmFsc2AvYGNhbmNlbGAvYHRvcF91cGAgb24gYSBwb29sZWQKZXNjcm93OiBwdXNoaW5nIHRoZSB3aG9sZSBwb29sZWQgdG90YWwgdG8gb25lIGFkZHJlc3Mgd291bGQgdmlvbGF0ZQpwZXItY29udHJpYnV0b3IgYWNjb3VudGluZy4gUG9vbGVkIHJlZnVuZHMgYXJlIHB1bGwtYmFzZWQKKGBjbGFpbV9yZWZ1bmRgKTsgcG9vbGVkIGZ1bmRpbmcgaXMgYGNvbnRyaWJ1dGVgLW9ubHkuAAAAABVOb3RTdXBwb3J0ZWRGb3JQb29sZWQAAAAAAAAhAAAAQFRoZSBmdW5kaW5nIGRlYWRsaW5lIHdhcyBub3Qgc3RyaWN0bHkgaW4gdGhlIGZ1dHVyZSBhdCBjcmVhdGlvbi4AAAAWSW52YWxpZEZ1bmRpbmdEZWFkbGluZQAAAAAAIgAAADhBIHNwbGl0IHNldHRsZW1lbnQgYW1vdW50IGlzIG91dHNpZGUgdGhlIGVzY3Jvd2VkIHJhbmdlLgAAABdJbnZhbGlkU2V0dGxlbWVudEFtb3VudAAAAAA0AAAAf2BzZXR0bGVgIG9uIGEgc3RyZWFtZWQgKHZlc3RpbmcpIG9yIG11bHRpLXBheWVlIHNwbGl0IGVzY3JvdzogdGhvc2UKaGF2ZSB0aGVpciBvd24gc2V0dGxlbWVudCBydWxlcywgc28gdXNlIGByZWxlYXNlYC9gcmVmdW5kYC4AAAAAFlNldHRsZW1lbnROb3RTdXBwb3J0ZWQAAAAAADUAAADSVGhlIG9wdGlvbmFsIHByb3RvY29sIGZlZSB3YXMgbWlzY29uZmlndXJlZCBhdCBjcmVhdGlvbjogYGJwc2AKYWJvdmUgW2BNQVhfRkVFX0JQU2BdICgxMCAlKSwgYSByZWNpcGllbnQgZXF1YWwgdG8gdGhlIGVzY3Jvdwpjb250cmFjdCBpdHNlbGYsIG9yIGFuIGFtb3VudCB0aGF0IHdvdWxkIG92ZXJmbG93IHRoZSBmZWUgbWF0aCDigJQKc2VlIGRvY3MvYWRyLzAwMTAuAAAAAAAKSW52YWxpZEZlZQAAAAAAIwAAAAAAAAAQSW52YWxpZFBheWVlTGlzdAAAACkAAAAAAAAADVRvb01hbnlQYXllZXMAAAAAAAAqAAAAAAAAAA5EdXBsaWNhdGVQYXllZQAAAAAAKwAAAAAAAAASSW52YWxpZEJhc2lzUG9pbnRzAAAAAAAsAAAAAAAAABNTcGxpdEFtb3VudE92ZXJmbG93AAAAAC0AAABCVGhlIGNvbnRyYWN0J3MgdG9rZW4gYmFsYW5jZSBpcyBiZWxvdyB0aGUgcmVxdWVzdGVkIHN0cmVhbSBwYXlvdXQuAAAAAAAQUG9vbEluc3VmZmljaWVudAAAAC8AAAA5YHdpdGhkcmF3YC9gZ2V0X3Zlc3RpbmdgIG9uIGFuIGVzY3JvdyB3aXRob3V0IGEgc2NoZWR1bGUuAAAAAAAAC05vdFN0cmVhbWVkAAAAADAAAAA9SW52YWxpZCBzdGFydC9lbmQgb3JkZXIgb3IgY2xpZmYgb3V0c2lkZSB0aGUgc2NoZWR1bGUgYm91bmRzLgAAAAAAABZJbnZhbGlkVmVzdGluZ1NjaGVkdWxlAAAAAAAxAAAAJU5vIHZlc3RlZCBhbW91bnQgaXMgbGVmdCB0byB3aXRoZHJhdy4AAAAAAAARTm90aGluZ1RvV2l0aGRyYXcAAAAAAAAyAAAAMVN0cmVhbXMgaGF2ZSBhIGZpeGVkIHRvdGFsOyBgdG9wX3VwYCBpcyByZWplY3RlZC4AAAAAAAAWU3RyZWFtVG9wVXBVbnN1cHBvcnRlZAAAAAAAMwAAAINUaGUgcmVmdW5kIGRlYWRsaW5lIGlzIGFic2VudCwgYWxyZWFkeSBlbGFwc2VkLCBvciB0aGUgcmVwbGFjZW1lbnQKZGVhZGxpbmUgaXMgbm90IHN0cmljdGx5IGxhdGVyIHRoYW4gdGhlIGN1cnJlbnQgb25lIChpc3N1ZSAjNDEpLgAAAAAWSW52YWxpZFJlZnVuZEV4dGVuc2lvbgAAAAAALgAAAGtBbiBvdXRib3VuZCByZWxlYXNlIHRyYW5zZmVyIGZhaWxlZDsgdGhlIGZ1bmRlZCBlc2Nyb3cgcmVtYWlucwpyZXRyeWFibGUgYW5kIG1heSBzdGlsbCB1c2UgaXRzIHJlZnVuZCBwYXRoLgAAAAANVW5kZWxpdmVyYWJsZQAAAAAAACQAAABQQSBkZXBvc2l0IHBhdGggd2FzIGNhbGxlZCB3aGlsZSB0aGUgZW1lcmdlbmN5IHBhdXNlIGlzIG9uIOKAlCBzZWUKZG9jcy9hZHIvMDAxMS4AAAAGUGF1c2VkAAAAAAAmAAAAXWBwYXVzZWAgb24gYW4gYWxyZWFkeS1wYXVzZWQgY29udHJhY3QuIFRoZSB0cmFuc2l0aW9uIGRpZCBub3QKaGFwcGVuLCBzbyBubyBldmVudCBpcyBlbWl0dGVkLgAAAAAAAA1BbHJlYWR5UGF1c2VkAAAAAAAAJwAAAFdgdW5wYXVzZWAgb24gYSBydW5uaW5nIGNvbnRyYWN0LiBUaGUgdHJhbnNpdGlvbiBkaWQgbm90IGhhcHBlbiwgc28Kbm8gZXZlbnQgaXMgZW1pdHRlZC4AAAAACU5vdFBhdXNlZAAAAAAAACgAAABnYHJlbGVhc2Vfd2l0aF9hdHRlc3RhdGlvbmAgd2FzIGNhbGxlZCBvbiBhbiBlc2Nyb3cgd2l0aCBubwpgYXR0ZXN0ZXJgIGNvbmZpZ3VyZWQgKFBoYXNlIEU1LCBpc3N1ZSAjNDIpLgAAAAAVQXR0ZXN0ZXJOb3RDb25maWd1cmVkAAAAAAAANgAAADdgZnVuZF9uZXh0YCBiZWZvcmUgdGhlIG5leHQgcGVyaW9kIGlzIGR1ZSAoaXNzdWUgIzExNSkuAAAAABBTY2hlZHVsZVRvb0Vhcmx5AAAANwAAADdgZnVuZF9uZXh0YCBhZnRlciBldmVyeSBwZXJpb2Qgd2FzIGZ1bmRlZCAoaXNzdWUgIzExNSkuAAAAABBTY2hlZHVsZUNvbXBsZXRlAAAAOAAAAE9gZnVuZF9uZXh0YCBvciBhIHNlY29uZCBgY2FuY2VsX3NjaGVkdWxlYCBvbiBhIGNhbmNlbGxlZCBzY2hlZHVsZQooaXNzdWUgIzExNSkuAAAAABFTY2hlZHVsZUNhbmNlbGxlZAAAAAAAADkAAAB6VGhlIHBheWVyJ3MgYWxsb3dhbmNlIGZvciB0aGlzIGNvbnRyYWN0IGlzIGJlbG93IG9uZSBwZXJpb2QncwphbW91bnQg4oCUIG9yIGhhcyBleHBpcmVkLCB3aGljaCByZWFkcyBhcyB6ZXJvIChpc3N1ZSAjMTE1KS4AAAAAABJBbGxvd2FuY2VFeGhhdXN0ZWQAAAAAADoAAABBQSBzY2hlZHVsZSB3aXRoIGEgemVybyBwZXJpb2Qgb3IgemVybyB0b3RhbCBwZXJpb2RzIChpc3N1ZSAjMTE1KS4AAAAAAAAPSW52YWxpZFNjaGVkdWxlAAAAADsAAAB2QSB1bmlxdWVuZXNzLWVuYWJsZWQgY3JlYXRpb24gdXNlZCBhbiBhbHJlYWR5LWluZGV4ZWQgcGFpci4gVXNlCmBnZXRfdW5pcXVlX2VzY3Jvd2AgdG8gcmVjb3ZlciB0aGUgb3JpZ2luYWwgZXNjcm93IGlkLgAAAAAAFUR1cGxpY2F0ZUNvbmRpdGlvblJlZgAAAAAAADwAAABaVGhlIHJlbGVhc2UgZGVhZGxpbmUgd2FzIG5vdCBzdHJpY3RseSBhZnRlciB0aGUgZnVuZGluZyBkZWFkbGluZSBhdCBjcmVhdGlvbiAoaXNzdWUgIzI4OCkuAAAAAAAWSW52YWxpZFJlbGVhc2VEZWFkbGluZQAAAAAAPQAAAGVgcmVsZWFzZV9taWxlc3RvbmVgIG9yIGBnZXRfbWlsZXN0b25lc2AgY2FsbGVkIG9uIGFuIGVzY3JvdyB3aXRob3V0IGEgbWlsZXN0b25lIHNjaGVkdWxlIChpc3N1ZSAjMjEpLgAAAAAAAAxOb3RNaWxlc3RvbmUAAAg0AAAAhk1pbGVzdG9uZSBzY2hlZHVsZSBpcyBlbXB0eSwgZXhjZWVkcyBgTUFYX01JTEVTVE9ORVNgLCBoYXMgYSBub24tcG9zaXRpdmUgdHJhbmNoZSwgb3ZlcmZsb3dzLCBvciBkb2VzIG5vdCBzdW0gdG8gYGFtb3VudGAgKGlzc3VlICMyMSkuAAAAAAAYSW52YWxpZE1pbGVzdG9uZVNjaGVkdWxlAAAINQAAADVNaWxlc3RvbmUgdHJhbmNoZSBpbmRleCBpcyBvdXQgb2YgYm91bmRzIChpc3N1ZSAjMjEpLgAAAAAAABVJbnZhbGlkTWlsZXN0b25lSW5kZXgAAAAAAAg2AAAAQVRoZSByZXF1ZXN0ZWQgbWlsZXN0b25lIHRyYW5jaGUgd2FzIGFscmVhZHkgcmVsZWFzZWQgKGlzc3VlICMyMSkuAAAAAAAAGE1pbGVzdG9uZUFscmVhZHlSZWxlYXNlZAAACDcAAABQTWlsZXN0b25lIGVzY3Jvd3MgaGF2ZSBhIGZpeGVkIHNjaGVkdWxlIHRvdGFsOyBgdG9wX3VwYCBpcyByZWplY3RlZCAoaXNzdWUgIzIxKS4AAAAZTWlsZXN0b25lVG9wVXBVbnN1cHBvcnRlZAAAAAAACDgAAACCVGhlIGVzY3JvdyBjYW4ndCBiZSBtaWdyYXRlZDogaXQgaXNuJ3QgYEZ1bmRlZGAsIGl0cyB0ZXJtcyBhcmUgaW52YWxpZCwKb3IgaXQgaXMgcG9vbGVkLCBzdHJlYW1lZCBvciBtaWxlc3RvbmUtYmFzZWQgKGlzc3VlICMxMTcpLgAAAAAAE01pZ3JhdGlvbk5vdEFsbG93ZWQAAAAttAAAAD9UaGlzIGRlcGxveW1lbnQgZG9lc24ndCB0cnVzdCB0aGUgc291cmNlIGNvbnRyYWN0IChpc3N1ZSAjMTE3KS4AAAAAFk1pZ3JhdGlvbkludmFsaWRTb3VyY2UAAAAALbUAAACMYHRyYW5zZmVyX3BheWVlYCB3YXMgY2FsbGVkIG9uIGEgc3BsaXQgZXNjcm93LiBJdHMgcGF5b3V0IHNoYXJlcyBhcmUKZml4ZWQgYXQgY3JlYXRpb24sIHNvIHRoZXJlIGlzIG5vIHNpbmdsZSBjbGFpbSB0byByZWFzc2lnbiAoaXNzdWUgIzQ1KS4AAAAdU3BsaXRQYXllZVRyYW5zZmVyVW5zdXBwb3J0ZWQAAAAAABGVAAAAlkEgZGVwb3NpdCBwYXRoIHdvdWxkIGxlYXZlIHRoZSBlc2Nyb3cgYWJvdmUgdGhlIGRlcGxveS10aW1lIHBlci10b2tlbgptYXhpbXVtIGFtb3VudCAoaXNzdWUgIzU2LCBwcm92aXNpb25hbCBjb2RlOyBtYWludGFpbmVycyBhc3NpZ24gdGhlCmZpbmFsIGNvZGUpLgAAAAAAEFRva2VuQ2FwRXhjZWVkZWQAABXg",
        "AAAABQAAAAAAAAAAAAAAFlJlZnVuZERlYWRsaW5lRXh0ZW5kZWQAAAAAAAEAAAAYcmVmdW5kX2RlYWRsaW5lX2V4dGVuZGVkAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAAAAAAADG9sZF9kZWFkbGluZQAAAAYAAAAAAAAAAAAAAAxuZXdfZGVhZGxpbmUAAAAGAAAAAAAAAAI=",
        "AAAAAAAAAAAAAAAIc29sdmVuY3kAAAABAAAAAAAAAAV0b2tlbgAAAAAAABMAAAABAAAD7QAAAAIAAAALAAAACw==",
        "AAAAAAAAAAAAAAAKY29udHJpYnV0ZQAAAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAKZ2V0X3Bvb2xlZAAAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAApQb29sZWREYXRhAAAAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAMY2xhaW1fcmVmdW5kAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAALY29udHJpYnV0b3IAAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAAQZ2V0X2NvbnRyaWJ1dGlvbgAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAAC2NvbnRyaWJ1dG9yAAAAABMAAAABAAAD6QAAA+gAAAfQAAAADENvbnRyaWJ1dGlvbgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAAAAAAASY2xvc2VfZmFpbGVkX3JvdW5kAAAAAAABAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAUY3JlYXRlX3Bvb2xlZF9lc2Nyb3cAAAAHAAAAAAAAAAdjcmVhdG9yAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAA5mdW5kaW5nX3RhcmdldAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAQZnVuZGluZ19kZWFkbGluZQAAAAYAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAAAAAAAbY3JlYXRlX3Bvb2xlZF9xdW9ydW1fZXNjcm93AAAAAAgAAAAAAAAAB2NyZWF0b3IAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAADmZ1bmRpbmdfdGFyZ2V0AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAJcmVsZWFzZXJzAAAAAAAD6gAAABMAAAAAAAAACXRocmVzaG9sZAAAAAAAAAQAAAAAAAAAEGZ1bmRpbmdfZGVhZGxpbmUAAAAGAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAAAAAAAeY3JlYXRlX3Bvb2xlZF9yZWxlYXNlX2RlYWRsaW5lAAAAAAAIAAAAAAAAAAdjcmVhdG9yAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAA5mdW5kaW5nX3RhcmdldAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAQZnVuZGluZ19kZWFkbGluZQAAAAYAAAAAAAAAEHJlbGVhc2VfZGVhZGxpbmUAAAPoAAAABgAAAAEAAAPpAAAABgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAhhQYXlzIGBwYXllZV9hbW91bnRgIG9mIGEgZnVuZGVkIGVzY3JvdyB0byBpdHMgcGF5ZWUgYW5kIHJldHVybnMgdGhlIHJlc3QKdG8gaXRzIHJlZnVuZCBkZXN0aW5hdGlvbiAoYHJlZnVuZF90b2AsIHRoZSBwYXllciB1bmxlc3Mgc2V0IGF0IGNyZWF0aW9uKS4KQSBzaW5nbGUgcmVsZWFzZXIgYXV0aG9yaXplcyB0aGUgc3BsaXQ7IHF1b3J1bSBlc2Nyb3dzIG11c3QgdXNlIHRoZQphcHByb3ZhbCBwYXRoLiBBcHBsaWVzIHRoZSBzYW1lIHJlbGVhc2UtdGltZSBhbmQgYWNjZXB0YW5jZSBnYXRlcyBhcwpgcmVsZWFzZWAsIHNvIGEgc3BsaXQgY2FuIG5ldmVyIGJ5cGFzcyB0aGVtLiBgcGF5ZWVfYW1vdW50YCBpcyBncm9zczoKYSBwcm90b2NvbCBmZWUsIGlmIHNldCwgY29tZXMgb3V0IG9mIHRoZSBwYXllZSdzIHNoYXJlIG9ubHkgYW5kIHRoZQpyZWZ1bmRlZCBwYXJ0IGlzIG5ldmVyIGNoYXJnZWQgKGRvY3MvYWRyLzAwMTApLiBTdHJlYW1lZCBhbmQKbXVsdGktcGF5ZWUgZXNjcm93cyBhbnN3ZXIgYFNldHRsZW1lbnROb3RTdXBwb3J0ZWRgLgAAAAZzZXR0bGUAAAAAAAMAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAMcGF5ZWVfYW1vdW50AAAACwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAHVBZGRzIGZ1bmRzIHRvIGEgZnVuZGVkIGVzY3JvdyB3aXRob3V0IGNoYW5naW5nIGl0cyBwYXJ0aWVzIG9yIGlkLgpPbmx5IGl0cyBvcmlnaW5hbCBwYXllciBtYXkgYXV0aG9yaXplIHRoZSB0cmFuc2Zlci4AAAAAAAAGdG9wX3VwAAAAAAADAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAMVSZWFkLW9ubHkgYWNjZXNzb3IgZm9yIGEgYEZ1bmRlZGAgZXNjcm93J3Mgc3RvcmVkIGBFc2Nyb3dEYXRhYAooaW5jbHVkaW5nIGBzcGVuZGVyYCwgcmVjb3JkZWQgZm9yIHRyYW5zcGFyZW5jeSBvbmx5IHdpdGggbm8gcmVsZWFzZQpvciByZWZ1bmQgcmlnaHRzKS4gUmV0dXJucyBgTm90Rm91bmRgIGZvciB1bmtub3duIG9yIHNldHRsZWQgaWRzLgAAAAAAAApnZXRfZXNjcm93AAAAAAABAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAQAAA+kAAAfQAAAACkVzY3Jvd0RhdGEAAAAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAO9SZWFkLW9ubHkgc3RhdHVzIHF1ZXJ5LiBSZWFkcyB0aGUgbGlnaHR3ZWlnaHQgYFN0YXR1c2AgZW50cnksIHdoaWNoCm91dGxpdmVzIHRoZSBmdWxsIHJlY29yZDogYSBzZXR0bGVkIGVzY3JvdyBrZWVwcyBhbnN3ZXJpbmcgYWZ0ZXIgaXRzCnJlY29yZCBpcyByZWNsYWltZWQgKGRvY3MvYWRyLzAwMTMpLCBzbyBgTm90Rm91bmRgIG1lYW5zIGV4YWN0bHkgb25lCnRoaW5nOiB0aGlzIGlkIHdhcyBuZXZlciBjcmVhdGVkLgAAAAAKZ2V0X3N0YXR1cwAAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAAxFc2Nyb3dTdGF0dXMAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAARpSZWFkcyB1cCB0byBgTUFYX0dFVF9FU0NST1dTYCBmdW5kZWQgZXNjcm93IHJlY29yZHMgaW4gb25lIGNhbGwuClVua25vd24gaWRzIGFuZCBzZXR0bGVkIGlkcyB3aG9zZSBmdWxsIHJlY29yZHMgd2VyZSByZWNsYWltZWQgcmV0dXJuCmBOb25lYDsgdXNlIGBnZXRfc3RhdHVzYCBvciBgZ2V0X3N0YXR1c2VzYCBmb3IgYSBzZXR0bGVkIGlkJ3MgdGVybWluYWwKc3RhdHVzLiBUaGUgb3Zlci1jYXAgY2FzZSByZXR1cm5zIGBCYXRjaFRvb0xhcmdlYCBiZWZvcmUgYW55IHBlcnNpc3RlbnQKcmVhZC4AAAAAAAtnZXRfZXNjcm93cwAAAAABAAAAAAAAAANpZHMAAAAD6gAAAAYAAAABAAAD6QAAA+oAAAPoAAAH0AAAAApFc2Nyb3dEYXRhAAAAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAX5SZWFkcyB1cCB0byBgTUFYX0dFVF9TVEFUVVNFU2AgZXNjcm93IHN0YXR1c2VzIGluIG9uZSBjYWxsLCBpbiBpbnB1dApvcmRlci4gUmVhZHMgb25seSBgRGF0YUtleTo6U3RhdHVzYCwgc28gc2V0dGxlZCBlc2Nyb3dzIHdob3NlIGZ1bGwKcmVjb3JkcyB3ZXJlIHJlY2xhaW1lZCAoZG9jcy9hZHIvMDAxMykgc3RpbGwgcmV0dXJuIHRoZWlyIHRlcm1pbmFsCnN0YXR1cywgd2hpbGUgYE5vbmVgIG1lYW5zIHRoZSBpZCB3YXMgbmV2ZXIgY3JlYXRlZC4gRHVwbGljYXRlIGlkcyBhcmUKYWxsb3dlZCBhbmQgYW5zd2VyZWQgYXQgZWFjaCBwb3NpdGlvbi4gVGhlIG92ZXItY2FwIGNhc2UgcmV0dXJucwpgQmF0Y2hUb29MYXJnZWAgYmVmb3JlIGFueSBwZXJzaXN0ZW50IHJlYWQuAAAAAAAMZ2V0X3N0YXR1c2VzAAAAAQAAAAAAAAADaWRzAAAAA+oAAAAGAAAAAQAAA+kAAAPqAAAD6AAAB9AAAAAMRXNjcm93U3RhdHVzAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAAJ5SZXR1cm5zIHRoZSBuZXh0IGlkIHRoYXQgYSBjcmVhdGlvbiBlbnRyeSBwb2ludCB3aWxsIGFzc2lnbi4gSXQgaXMgYQpyZWFkLW9ubHkgdmlldyBvZiB0aGUgaW5zdGFuY2UgY291bnRlcjsgYW4gdW5kZXBsb3llZCBvciB1bnRvdWNoZWQKY29udHJhY3QgcmVwb3J0cyB6ZXJvLgAAAAAADm5leHRfZXNjcm93X2lkAAAAAAAAAAAAAQAAAAY=",
        "AAAAAAAAALpSZXR1cm5zIHRoZSBlc2Nyb3cgaWQgaW5kZXhlZCBmb3IgYSB1bmlxdWVuZXNzLWVuYWJsZWQgYChwYXllciwKY29uZGl0aW9uX3JlZilgIHBhaXIsIGlmIG9uZSBleGlzdHMuIFRoZSBpbmRleCBpcyByZXRhaW5lZCB0aHJvdWdoCnNldHRsZW1lbnQgYW5kIGV4cGlyZXMgd2l0aCBpdHMgcGVyc2lzdGVudCBzdG9yYWdlIFRUTC4AAAAAABFnZXRfdW5pcXVlX2VzY3JvdwAAAAAAAAIAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAABAAAD6AAAAAY=",
        "AAAAAAAAAHhUcmFuc2ZlcnMgdmVzdGVkIHRva2VucyB0byB0aGUgcGF5ZWUgYW5kIHJlZHVjZXMgdGhlIHJlbWFpbmluZwplc2Nyb3cgYW1vdW50IGFuZCBwZXItdG9rZW4gbGlhYmlsaXR5IGJ5IHRoZSBzYW1lIGFtb3VudC4AAAAId2l0aGRyYXcAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllZQAAAAAAABMAAAABAAAD6QAAAAsAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAEZSZXR1cm5zIGN1cnJlbnQgdmVzdGVkLCB3aXRoZHJhd24sIGFuZCBjbGFpbWFibGUgYW1vdW50cyBmb3IgYSBzdHJlYW0uAAAAAAALZ2V0X3Zlc3RpbmcAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAAtWZXN0aW5nSW5mbwAAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAXdNb3ZlcyBvbmUgb3JkaW5hcnkgZnVuZGVkIGVzY3JvdyB0byBhIHRydXN0ZWQgbmV3ZXIgZGVwbG95bWVudC4KClRoZSBwYXllciBhbmQgdGhlIHNvbGUgcmVsZWFzZXIgYm90aCBhdXRob3JpemUgdGhpcyBvcGVyYXRpb24uIFRoZQpyZWNlaXZlciBjYWxscyBgaW1wb3J0X2Zyb21gIG9uIHRoZSBkZXN0aW5hdGlvbiwgd2hpY2ggdHJhbnNmZXJzIHRoZQpleGFjdCB0b2tlbiBiYWxhbmNlIGFuZCBzdG9yZXMgdGhlIHNhbWUgZXNjcm93IHRlcm1zLiBTb3JvYmFuIG1ha2VzIHRoZQpuZXN0ZWQgY2FsbCBhdG9taWM6IGlmIGltcG9ydCwgdHJhbnNmZXIsIG9yIGFueSB2YWxpZGF0aW9uIGZhaWxzLCB0aGUKc291cmNlIGVzY3JvdyByZW1haW5zIHVudG91Y2hlZC4AAAAACWV4cG9ydF90bwAAAAAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAADG5ld19jb250cmFjdAAAABMAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAQNJbXBvcnRzIGFuIGVzY3JvdyBvbmx5IHdoZW4gY2FsbGVkIGJ5IGFuIGV4cGxpY2l0bHkgdHJ1c3RlZCBzb3VyY2UKZGVwbG95bWVudC4gYHNvdXJjZS5yZXF1aXJlX2F1dGgoKWAgaXMgaW50ZW50aW9uYWw6IGl0IHByZXZlbnRzIGFuCmV4dGVybmFsbHkgc3VwcGxpZWQgc291cmNlIGFkZHJlc3MgZnJvbSBiZWluZyB1c2VkIHRvIG1pbnQgYSBmYWtlCmVzY3JvdywgZXZlbiBpZiBhIGNhbGxlciBrbm93cyBhbiBhZGRyZXNzIG9uIHRoZSBhbGxvd2xpc3QuAAAAAAtpbXBvcnRfZnJvbQAAAAACAAAAAAAAAAZzb3VyY2UAAAAAABMAAAAAAAAABGRhdGEAAAfQAAAACkVzY3Jvd0RhdGEAAAAAAAEAAAPpAAAABgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAL9RdW9ydW0gY291bnRlcnBhcnQgb2YgW2BleHBvcnRfdG9gXS4gRXZlcnkgcmVsZWFzZXIgaW4gYGFwcHJvdmVyc2AKYXV0aG9yaXplcyB0aGUgZXhhY3QgaW52b2NhdGlvbiwgYXQgbGVhc3QgdGhlIHN0b3JlZCB0aHJlc2hvbGQgbXVzdCBiZQpwcmVzZW50LCBhbmQgdGhlIHBheWVyIGFsc28gYXV0aG9yaXplcyB0aGUgbWlncmF0aW9uLgAAAAAYZXhwb3J0X3RvX3dpdGhfYXBwcm92YWxzAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAMbmV3X2NvbnRyYWN0AAAAEwAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAANZTZXRzLCBvbmNlLCB0aGUgb2xkZXIgZGVwbG95bWVudHMgdGhpcyBvbmUgYWNjZXB0cyBlc2Nyb3dzIGZyb20uIE9ubHkKdGhlIHBhdXNlIGFkbWluIG1heSBjYWxsIGl0LCBhbmQgdGhlIGxpc3QgY2FuJ3QgYmUgY2hhbmdlZCBhZnRlcndhcmRzLgpLZXB0IG91dCBvZiBgX19jb25zdHJ1Y3RvcmAgc28gdGhlIGNvbnN0cnVjdG9yJ3MgYXJndW1lbnRzIHN0YXkgdGhlIHNhbWUuAAAAAAAbY29uZmlndXJlX21pZ3JhdGlvbl9zb3VyY2VzAAAAAAIAAAAAAAAABWFkbWluAAAAAAAAEwAAAAAAAAAHc291cmNlcwAAAAPqAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAWlGdW5kcyB0aGUgbmV4dCBkdWUgcGVyaW9kIG9mIGEgc2NoZWR1bGUuIEFueW9uZSBtYXkgY2FsbCBpdCAoYQprZWVwZXIpOiB0aGUgcGF5ZXIncyBhbGxvd2FuY2UgaXMgdGhlIGF1dGhvcml6YXRpb24sIHNvIG5laXRoZXIKdGhlIGtlZXBlciBub3IgdGhlIHBheWVyIHNpZ25zLiBFeGFjdGx5IG9uZSBwZXJpb2QgaXMgZnVuZGVkIHBlcgpjYWxsIOKAlCBhIGxhdGUgdHJpZ2dlciBuZXZlciBjcmVhdGVzIHNldmVyYWwgcGVyaW9kcyBhdCBvbmNlOyB0aGUKbmV4dCBwZXJpb2Qgc2ltcGx5IGJlY29tZXMgZHVlIGltbWVkaWF0ZWx5IGFuZCBuZWVkcyBhbm90aGVyIGNhbGwuClJldHVybnMgdGhlIG5ldyBwZXJpb2QgZXNjcm93J3MgaWQuAAAAAAAACWZ1bmRfbmV4dAAAAAAAAAEAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAABAAAD6QAAAAYAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAADJSZWFkLW9ubHkgYWNjZXNzb3IgZm9yIGEgc2NoZWR1bGUncyBzdG9yZWQgcmVjb3JkLgAAAAAADGdldF9zY2hlZHVsZQAAAAEAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAABAAAD6QAAB9AAAAARUmVjdXJyaW5nU2NoZWR1bGUAAAAAAAfQAAAABUVycm9yAAAA",
        "AAAAAAAAAJ5SZWFkcyB1cCB0byBgTUFYX0dFVF9TQ0hFRFVMRVNgIHNjaGVkdWxlIHJlY29yZHMgaW4gb25lIGNhbGwuIFVua25vd24KaWRzIHJldHVybiBgTm9uZWA7IHRoZSBvdmVyLWNhcCBjYXNlIHJldHVybnMgYEJhdGNoVG9vTGFyZ2VgIGJlZm9yZSBhbnkKcGVyc2lzdGVudCByZWFkLgAAAAAADWdldF9zY2hlZHVsZXMAAAAAAAABAAAAAAAAAANpZHMAAAAD6gAAAAYAAAABAAAD6QAAA+oAAAPoAAAH0AAAABFSZWN1cnJpbmdTY2hlZHVsZQAAAAAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAIJDYW5jZWxzIGEgc2NoZWR1bGUuIE9ubHkgdGhlIHBheWVyLCB3aG8gbXVzdCBhdXRob3JpemUuIFBlcmlvZAplc2Nyb3dzIGFscmVhZHkgY3JlYXRlZCBhcmUgaW5kZXBlbmRlbnQgcmVjb3JkcyBhbmQgYXJlIHVuYWZmZWN0ZWQuAAAAAAAPY2FuY2VsX3NjaGVkdWxlAAAAAAIAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAAAAAAABXBheWVyAAAAAAAAEwAAAAEAAAPpAAAAAgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAWxSZWNvcmRzIGEgcmVjdXJyaW5nIGZ1bmRpbmcgc2NoZWR1bGUuIE5vdGhpbmcgaXMgZnVuZGVkIHlldDogdGhlCnBheWVyIGdyYW50cyB0aGUgYWxsb3dhbmNlIHNlcGFyYXRlbHksIHdpdGggdGhlIHRva2VuJ3Mgb3duCmBhcHByb3ZlYCwgdXAgdG8gd2hhdGV2ZXIgY2FwIHRoZXkgY2hvb3NlLiBUaGUgZmlyc3QgcGVyaW9kIGlzIGR1ZQphdCBgZmlyc3RfZHVlYDsgYSBgZmlyc3RfZHVlYCBhbHJlYWR5IHBhc3NlZCBtZWFucyB0aGUgZmlyc3QKYGZ1bmRfbmV4dGAgbWF5IHJ1biBpbW1lZGlhdGVseS4gTGlrZSBldmVyeSBkZXBvc2l0IHBhdGgsIHRoaXMgaXMKZ2F0ZWQgYnkgdGhlIGVtZXJnZW5jeSBwYXVzZSAoZG9jcy9hZHIvMDAxMSkuAAAAD2NyZWF0ZV9zY2hlZHVsZQAAAAAKAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAAFHJlZnVuZF9hZnRlcl9zZWNvbmRzAAAD6AAAAAYAAAAAAAAADnBlcmlvZF9zZWNvbmRzAAAAAAAGAAAAAAAAAA10b3RhbF9wZXJpb2RzAAAAAAAABAAAAAAAAAAJZmlyc3RfZHVlAAAAAAAABgAAAAEAAAPpAAAABgAAB9AAAAAFRXJyb3IAAAA=",
        "AAAAAAAAAJRSZXR1cm5zIHRoZSBuZXh0IHNjaGVkdWxlIGlkIHRoYXQgYGNyZWF0ZV9zY2hlZHVsZWAgd2lsbCBhc3NpZ24uIEl0IGlzCmEgcmVhZC1vbmx5IHZpZXcgb2YgdGhlIGluc3RhbmNlIGNvdW50ZXI7IGFuIHVudG91Y2hlZCBjb250cmFjdApyZXBvcnRzIHplcm8uAAAAEG5leHRfc2NoZWR1bGVfaWQAAAAAAAAAAQAAAAY=",
        "AAAAAAAAAWNSb3RhdGVzIGEgZnVuZGVkIGVzY3JvdydzIHJlbGVhc2VyLiBCb3RoIHRoZSBjdXJyZW50IHJlbGVhc2VyIGFuZApwYXllciBtdXN0IGF1dGhvcml6ZSB0aGUgY2hhbmdlOyB0aGUgcGF5ZXIncyBjb25zZW50IHByZXZlbnRzIGEKY29tcHJvbWlzZWQgcmVsZWFzZXIgZnJvbSBzaWxlbnRseSBhcHBvaW50aW5nIGFuIGF0dGFja2VyLiBUaGUKcmVwbGFjZW1lbnQgY2Fubm90IGJlIHRoZSBjdXJyZW50IHJlbGVhc2VyIChhIG5vLW9wIHJvdGF0aW9uIHdvdWxkCnJld3JpdGUgdGhlIHNhbWUgZGF0YSBhbmQgZW1pdCBhIG1pc2xlYWRpbmcgYHJvdGF0ZWAgZXZlbnQpLCB0aGUKY29udHJhY3QgaXRzZWxmLCBvciB0aGUgcGF5ZWUuAAAAAA9yb3RhdGVfcmVsZWFzZXIAAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAxuZXdfcmVsZWFzZXIAAAATAAAAAQAAA+kAAAACAAAH0AAAAAVFcnJvcgAAAA==",
        "AAAAAAAAA25Sb3RhdGVzIG9uZSBtZW1iZXIgb2YgYW4gTS1vZi1OIHJlbGVhc2VyIHNldCAoaXNzdWUgIzI5NCwgQURSIDAwMDkpLgpUaGUgZXNjcm93IG11c3QgYmUgYEZ1bmRlZGAuIEF0IGxlYXN0IGB0aHJlc2hvbGRgIGRpc3RpbmN0IG1lbWJlcnMKb2YgdGhlIGN1cnJlbnQgc2V0IG11c3QgYXV0aG9yaXplIHRoaXMgZXhhY3QgaW52b2NhdGlvbgooYGNoZWNrX2FwcHJvdmFsc2ApLCBhbmQgdGhlIHN0b3JlZCBwYXllciBtdXN0IGF1dGhvcml6ZSB0b28g4oCUIHRoZQpwYXllcidzIGNvbnNlbnQgaXMgdGhlIHJlY292ZXJ5IGd1YXJkLCBhcyBpbiBzaW5nbGUgcm90YXRpb24uCgpUaGUgb3V0Z29pbmcgbWVtYmVyJ3MgYXBwcm92YWwgY291bnRzIHRvd2FyZCB0aGUgdGhyZXNob2xkOiBpdCBpcwpzdGlsbCBhIG1lbWJlciB1bnRpbCB0aGUgcm90YXRpb24gbGFuZHMsIGFuZCBleGNsdWRpbmcgaXQgd291bGQKbWFrZSByZWNvdmVyeSBpbXBvc3NpYmxlIHdoZW4gb25seSBgdGhyZXNob2xkYCBtZW1iZXJzIGNhbiBzaWduLgpJZiB0aGUgcGF5ZXIgaXMgYWxzbyBhIHJlbGVhc2VyLCBvbmUgc2lnbmF0dXJlIHNhdGlzZmllcyBib3RoCnJvbGVzLiBUaGUgc2V0IHNpemUgYW5kIHRocmVzaG9sZCBhcmUgdW5jaGFuZ2VkLCBzbwpgdGhyZXNob2xkIDw9IHJlbGVhc2Vycy5sZW4oKWAga2VlcHMgaG9sZGluZy4gYG9sZGAgbXVzdCBiZSBhCmN1cnJlbnQgbWVtYmVyOyBgbmV3YCBtdXN0IG5vdCBhbHJlYWR5IGJlIGEgbWVtYmVyLCBtdXN0IG5vdCBiZQp0aGUgY29udHJhY3QgaXRzZWxmLCBhbmQgbXVzdCBub3QgYmUgdGhlIHBheWVlLiBFbWl0cyB0aGUgc2FtZQpgcm90YXRlYCBldmVudCBhcyBzaW5nbGUgcm90YXRpb24sIGNhcnJ5aW5nIG9sZCBhbmQgbmV3LgAAAAAAHnJvdGF0ZV9yZWxlYXNlcl93aXRoX2FwcHJvdmFscwAAAAAABAAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAAAAAAADG9sZF9yZWxlYXNlcgAAABMAAAAAAAAADG5ld19yZWxlYXNlcgAAABMAAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA" ]),
      options
    )
  }
  public readonly fromJSON = {
    get_milestones: this.txFromJSON<Result<Array<MilestoneTranche>>>,
        release_milestone: this.txFromJSON<Result<void>>,
        create_milestone_escrow: this.txFromJSON<Result<u64>>,
        release_with_attestation: this.txFromJSON<Result<void>>,
        create_escrow_with_attester: this.txFromJSON<Result<u64>>,
        transfer_payee: this.txFromJSON<Result<void>>,
        cancel: this.txFromJSON<Result<void>>,
        refund: this.txFromJSON<Result<void>>,
        release: this.txFromJSON<Result<void>>,
        settle_many: this.txFromJSON<Result<Array<Result<void>>>>,
        refund_with_approvals: this.txFromJSON<Result<void>>,
        release_with_approvals: this.txFromJSON<Result<void>>,
        extend_refund_after: this.txFromJSON<Result<void>>,
        version: this.txFromJSON<string>,
        get_token_caps: this.txFromJSON<Array<TokenCap>>,
        get_allowed_tokens: this.txFromJSON<Array<string>>,
        pause: this.txFromJSON<Result<void>>,
        unpause: this.txFromJSON<Result<void>>,
        is_paused: this.txFromJSON<boolean>,
        get_pause_admin: this.txFromJSON<Option<string>>,
        accept: this.txFromJSON<Result<void>>,
        create_escrow: this.txFromJSON<Result<u64>>,
        create_escrows: this.txFromJSON<Result<Array<u64>>>,
        create_escrow_from: this.txFromJSON<Result<u64>>,
        create_split_escrow: this.txFromJSON<Result<u64>>,
        create_streamed_escrow: this.txFromJSON<Result<u64>>,
        create_escrow_release_time: this.txFromJSON<Result<u64>>,
        create_escrow_with_options: this.txFromJSON<Result<u64>>,
        create_escrow_with_releasers: this.txFromJSON<Result<u64>>,
        create_escrow_with_acceptance: this.txFromJSON<Result<u64>>,
        create_escrow_with_uniqueness: this.txFromJSON<Result<u64>>,
        solvency: this.txFromJSON<readonly [i128, i128]>,
        contribute: this.txFromJSON<Result<void>>,
        get_pooled: this.txFromJSON<Result<PooledData>>,
        claim_refund: this.txFromJSON<Result<void>>,
        get_contribution: this.txFromJSON<Result<Option<Contribution>>>,
        close_failed_round: this.txFromJSON<Result<void>>,
        create_pooled_escrow: this.txFromJSON<Result<u64>>,
        create_pooled_quorum_escrow: this.txFromJSON<Result<u64>>,
        create_pooled_release_deadline: this.txFromJSON<Result<u64>>,
        settle: this.txFromJSON<Result<void>>,
        top_up: this.txFromJSON<Result<void>>,
        get_escrow: this.txFromJSON<Result<EscrowData>>,
        get_status: this.txFromJSON<Result<EscrowStatus>>,
        get_escrows: this.txFromJSON<Result<Array<Option<EscrowData>>>>,
        get_statuses: this.txFromJSON<Result<Array<Option<EscrowStatus>>>>,
        next_escrow_id: this.txFromJSON<u64>,
        get_unique_escrow: this.txFromJSON<Option<u64>>,
        withdraw: this.txFromJSON<Result<i128>>,
        get_vesting: this.txFromJSON<Result<VestingInfo>>,
        export_to: this.txFromJSON<Result<u64>>,
        import_from: this.txFromJSON<Result<u64>>,
        export_to_with_approvals: this.txFromJSON<Result<u64>>,
        configure_migration_sources: this.txFromJSON<Result<void>>,
        fund_next: this.txFromJSON<Result<u64>>,
        get_schedule: this.txFromJSON<Result<RecurringSchedule>>,
        get_schedules: this.txFromJSON<Result<Array<Option<RecurringSchedule>>>>,
        cancel_schedule: this.txFromJSON<Result<void>>,
        create_schedule: this.txFromJSON<Result<u64>>,
        next_schedule_id: this.txFromJSON<u64>,
        rotate_releaser: this.txFromJSON<Result<void>>,
        rotate_releaser_with_approvals: this.txFromJSON<Result<void>>
  }
}