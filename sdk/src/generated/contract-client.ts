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





export type DataKey = {tag: "Escrow", values: readonly [u64]} | {tag: "NextId", values: void} | {tag: "Status", values: readonly [u64]} | {tag: "AllowedTokens", values: void} | {tag: "PauseAdmin", values: void} | {tag: "Paused", values: void} | {tag: "Pooled", values: readonly [u64]} | {tag: "Contribution", values: readonly [u64, string]} | {tag: "Liability", values: readonly [string]} | {tag: "Vesting", values: readonly [u64]} | {tag: "Withdrawn", values: readonly [u64]} | {tag: "TotalAmount", values: readonly [u64]} | {tag: "UniqueRef", values: readonly [string, string]} | {tag: "RecurringSchedule", values: readonly [u64]} | {tag: "NextScheduleId", values: void} | {tag: "TrustedMigrationSources", values: void} | {tag: "MigrationSourcesConfigured", values: void};



/**
 * One entry of a `create_escrows` batch. Mirrors the single-escrow
 * creation parameters minus the batch-wide `payer`.
 */
export interface CreateItem {
  amount: i128;
  condition_ref: string;
  payee: string;
  refund_after: Option<u64>;
  releaser: string;
  token: string;
}


export interface EscrowData {
  /**
 * Ledger timestamp at which the payee accepted, if any.
 */
accepted_at: Option<u64>;
  amount: i128;
  /**
 * Optional attester key (ed25519 public key) for attestation-based
 * release (Phase E5, issue #42). `None` means the escrow can only
 * be released by its releaser(s). Set once at creation, never
 * changed.
 */
attester: Option<Buffer>;
  /**
 * Opaque caller-supplied reference the contract stores but never
 * interprets (docs/adr/0001). This field is **public on-chain forever**,
 * like the rest of `EscrowData` (docs/threat-model.md T9): never put
 * private, personal or sensitive data here. Pass an opaque, meaningless
 * id such as a UUID or an internal record id.
 */
condition_ref: string;
  /**
 * Fee rate in basis points of `amount` (capped at [`MAX_FEE_BPS`]
 * = 10 %), taken once at release, rounded **down** with the
 * remainder to the payee — see docs/adr/0010.
 */
fee_bps: Option<u32>;
  /**
 * Optional protocol fee recipient, set once at `create_escrow` time
 * and paid at release (never on refund) — see docs/adr/0010. Stored
 * as one (recipient, bps) pair in two fields so both are always set
 * together or not at all (creation-time rule, `InvalidFee`
 * otherwise). `None` (with no bps) means no fee: the payee receives
 * the full `amount`, exactly as before this field existed.
 */
fee_recipient: Option<string>;
  /**
 * If true, invoke the contract payee's `on_escrow_released` hook after
 * the payout transfer. A failed callback reverts the whole release.
 */
notify_payee: boolean;
  payee: string;
  /**
 * Direct release recipients; ordinary escrows store one 10,000-bps share.
 */
payees: Array<PayeeShare>;
  /**
 * The funder: authorises and pays for the escrow at creation. Also
 * the refund destination unless `refund_to` says otherwise.
 */
payer: string;
  /**
 * Optional deadline (unix seconds) after which `refund` opens to
 * anyone — still only to `refund_to`. `None` means no timeout,
 * behaviour identical to before this field existed — see docs/adr/0004.
 */
refund_after: Option<u64>;
  /**
 * Where **every** refund path (releaser, timeout) sends the funds.
 * Fixed at creation under the funder's auth and never chosen at
 * payout, so invariant I1 holds; defaults to `payer` when omitted at
 * creation — see docs/adr/0009.
 */
refund_to: string;
  /**
 * Earliest ledger timestamp at which release is allowed.
 */
release_not_before: Option<u64>;
  /**
 * Addresses permitted to settle this escrow — see docs/adr/0002 for the
 * per-escrow releaser, and docs/adr/0007 for M-of-N sets. A plain
 * single-releaser escrow stores exactly one entry here.
 */
releasers: Array<string>;
  /**
 * Whether release requires the payee's explicit acceptance.
 */
requires_acceptance: boolean;
  status: EscrowStatus;
  /**
 * How many *distinct* addresses from `releasers` must authorize one
 * settlement. Always `>= 1` and `<= releasers.len()`; `1` means any
 * single releaser can settle (the pre-quorum behaviour).
 */
threshold: u32;
  token: string;
}


/**
 * Direct recipient and share of a split release, in basis points.
 */
export interface PayeeShare {
  basis_points: u32;
  payee: string;
}


/**
 * One entry of a `create_escrows` batch. Mirrors the single-escrow
 * creation parameters minus the batch-wide `payer`.
 * Immutable funding configuration of a pooled escrow (issue #113,
 * docs/adr/0011). Existence of this record under `DataKey::Pooled(id)` is
 * what makes an escrow "pooled"; the aggregate funded amount lives in
 * `EscrowData.amount` (one source of truth shared with `settle()`).
 */
export interface PooledData {
  /**
 * Unix seconds until which `contribute` is accepted. When it passes
 * with the target unmet, the round has failed: contributions are
 * frozen forever and every contributor may pull their exact recorded
 * amount back with `claim_refund` — the escrow can never be released.
 */
funding_deadline: u64;
  /**
 * Total the contributors must reach for release to become possible.
 * Strictly positive, fixed at creation, never changed afterwards.
 */
funding_target: i128;
  /**
 * Optional unix seconds after which contributors can pull their
 * contributions back with `claim_refund` even if the pool reached its
 * target, preventing a lost releaser key from locking funds forever (issue #288).
 */
release_deadline: Option<u64>;
}


export interface VestingInfo {
  claimable_amount: i128;
  schedule: VestingSchedule;
  total_amount: i128;
  vested_amount: i128;
  withdrawn_amount: i128;
}


/**
 * One payer's record on a pooled escrow (issue #113, docs/adr/0011).
 * `amount` accumulates every accepted contribution from that payer;
 * `refunded` is the claim-completion marker that makes a second payout
 * impossible. Records are only ever written by `contribute` and
 * `claim_refund`, each under the contributor's own authorization.
 */
export interface Contribution {
  amount: i128;
  refunded: boolean;
}

export type EscrowStatus = {tag: "Funded", values: void} | {tag: "Released", values: void} | {tag: "Refunded", values: void} | {tag: "Cancelled", values: void};

/**
 * What one `settle_many` operation does to its escrow (issue #29).
 */
export type SettleAction = {tag: "Release", values: void} | {tag: "Refund", values: void};



/**
 * A stream vests linearly from `start` through `end`; an optional cliff
 * delays availability until its timestamp.
 */
export interface VestingSchedule {
  cliff: Option<u64>;
  end: u64;
  start: u64;
}


/**
 * A recurring funding schedule (issue #115, ADR 0015): the payer
 * records the terms once, then any keeper funds one period at a time
 * with `fund_next`, each period becoming a normal escrow. The payer's
 * SEP-41 allowance caps what can ever be pulled; cancelling stops
 * future periods without touching escrows already created.
 */
export interface RecurringSchedule {
  /**
 * Amount pulled for each period.
 */
amount: i128;
  /**
 * Set by `cancel_schedule`; a cancelled schedule never funds again.
 */
cancelled: boolean;
  /**
 * Stored verbatim on every period escrow (same rule as
 * `EscrowData.condition_ref`: opaque, public on-chain forever).
 */
condition_ref: string;
  /**
 * Ledger timestamp the next period becomes due.
 */
next_due: u64;
  payee: string;
  payer: string;
  /**
 * Seconds between period due times.
 */
period_seconds: u64;
  /**
 * Periods already funded.
 */
periods_funded: u32;
  /**
 * Relative refund window, in seconds, applied to each period escrow
 * when it is funded: the period escrow's `refund_after` is the
 * ledger timestamp at funding plus this window. `None` means no
 * refund deadline. Relative on purpose: an absolute deadline stored
 * at creation would pass while periods remain, and every later
 * `fund_next` would fail the creation path's `refund_after <= now`
 * check, so the schedule could never complete.
 */
refund_after_seconds: Option<u64>;
  /**
 * Single releaser of every period escrow.
 */
releaser: string;
  token: string;
  /**
 * How many periods the schedule funds in total.
 */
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
   * The escrow shape is not supported by the first migration protocol
   * (pooled and vesting escrows have auxiliary records that need their own
   * migration payload).
   */
  11700: {message:"MigrationNotAllowed"},
  /**
   * The receiving deployment is not configured to trust the source
   * deployment, or the source did not authorize the import call.
   */
  11701: {message:"MigrationInvalidSource"}
}


export interface Client {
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
   * Lets the payer take the funds back **before the payee accepts**
   * (docs/adr/0010): returns the escrowed `amount` to `refund_to` (the
   * `payer` unless a sponsor destination was fixed at creation, ADR
   * 0009) and marks the escrow `Cancelled`. Allowed only while **all**
   * hold:
   *
   * - `payer` is the escrow's stored payer and authorizes the call;
   * - the escrow is still `Funded` (`NotFunded` otherwise — never after
   * a release, refund or earlier cancel);
   * - it was created with `requires_acceptance`
   * (`AcceptanceNotConfigured` otherwise — without the gate there is
   * no acceptance step to race, so no cancel window exists);
   * - the payee has not accepted (`AlreadyAccepted` otherwise).
   *
   * The destination is read from storage, so invariant I1 is unchanged.
   * Payees: do not rely on a `requires_acceptance` escrow until you
   * have called `accept`. `accept` and `cancel` race on one ledger
   * state: whichever lands first wins and the other fails.
   */
  cancel: ({escrow_id, payer}: {escrow_id: u64, payer: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a refund transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the escrowed `amount` to the escrow's `refund_to` (the
   * `payer` unless a different destination was fixed at creation —
   * docs/adr/0009). Same state rule as
   * `release` (only while `Funded`), but two callers are authorised:
   *
   * - the escrow's releaser (docs/adr/0002), always; or
   * - **anyone**, once `refund_after` has been reached — the timeout
   * refund path for a lost/unsignable releaser key (docs/adr/0004); or
   * - the stored payee, at any time while the escrow is `Funded`, as a
   * voluntary refund that emits `PayeeRefunded` (ADR 0010).
   *
   * The destination never changes: timeout or not, funds only ever go
   * to the stored `refund_to`, which no caller can influence. With no
   * `refund_after` set, behaviour is identical to before the timeout
   * existed — releaser only. On an M-of-N escrow the releaser path needs
   * a threshold of 1; otherwise use `refund_with_approvals` (the timeout
   * path stays open to anyone).
   *
   * Deliberately **not** gated by the emergency pause (docs/adr/0011):
   * pausing new deposits must never trap funds already e
   */
  refund: ({escrow_id, caller}: {escrow_id: u64, caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a release transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves the escrowed `amount` to `payee`. Only the escrow's releaser
   * may call this — the contract enforces WHO, never WHY (ADR 0001). On
   * an M-of-N escrow this single-caller path is only allowed when the
   * threshold is 1; otherwise use `release_with_approvals`.
   *
   * Deliberately **not** gated by `refund_after` (docs/adr/0004): after
   * the deadline the releaser can still release, racing any timeout
   * refund — whoever lands first wins and the other fails `NotFunded`.
   *
   * Also deliberately **not** gated by the emergency pause
   * (docs/adr/0011): funds must always be able to leave an existing
   * escrow, whatever state new deposits are in.
   * If the escrow was created with a fee (docs/adr/0010), the fee comes
   * off the top — `⌊amount × fee_bps ÷ 10 000⌋` goes to `fee_recipient`,
   * the exact remainder to `payee`, so the two transfers always sum to
   * the escrowed `amount`. No fee is ever taken on `refund`.
   */
  release: ({escrow_id, caller}: {escrow_id: u64, caller: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a settle_many transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Settles many escrows in one transaction (issue #29, docs/adr/0012) —
   * the fast path for threat model T1's "race the attacker" response and
   * for high-volume integrators. Each `(escrow_id, action)` is checked
   * exactly like the single-escrow entry point it mirrors:
   *
   * - `Release`: `caller` must be a releaser of that escrow with
   * threshold 1, the escrow must be `Funded`, a pooled escrow must be
   * fully funded, and `release_not_before`/payee acceptance apply.
   * - `Refund`: pooled escrows are rejected; `caller` may be the stored
   * payee for a voluntary refund, or must be a releaser (threshold 1)
   * unless `refund_after` has passed, in which case anyone may refund —
   * always to the stored `refund_to`.
   *
   * `caller` authorizes the whole batch once. Per-op authority comes
   * only from each escrow's own stored releaser set, so a batch can never
   * settle an escrow whose releaser is someone else: that op returns
   * `Unauthorized` and touches nothing.
   *
   * **Best-effort with per-op results:** the returned vector has one
   * entry per input op, in input o
   */
  settle_many: ({caller, ops}: {caller: string, ops: Array<readonly [u64, SettleAction]>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Result<void>>>>>

  /**
   * Construct and simulate a refund_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Returns the escrowed `amount` to `refund_to` on behalf of an M-of-N
   * releaser set (docs/adr/0007). Same approval rules as
   * `release_with_approvals`. The timeout refund path in `refund` stays
   * available as well: once `refund_after` passes, anyone can return the
   * funds to the payer without approvals.
   */
  refund_with_approvals: ({escrow_id, approvers}: {escrow_id: u64, approvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a release_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Moves the escrowed `amount` to `payee` on behalf of an M-of-N
   * releaser set (docs/adr/0007). Every address in `approvers` must be a
   * releaser, appear at most once, and authorize this exact invocation;
   * at least `threshold` distinct approvers are required. Approvals are
   * not stored between calls, so there is nothing to clear on settlement
   * and no approval to replay — a settled escrow fails `NotFunded`.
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
   * Construct and simulate a configure_migration_sources transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * One-time configuration for a new deployment's trusted migration
   * sources. It is separate from `__constructor` to preserve the existing
   * constructor ABI on Soroban, and becomes immutable after this call.
   */
  configure_migration_sources: ({admin, sources}: {admin: string, sources: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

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
   * Batch version of `create_escrow`. Creates one escrow per item, in
   * input order, and returns the new ids in the same order as `items`.
   * `payer` authorizes once for the whole call. Fails atomically: if
   * any item is invalid (bad amount, past `refund_after`, oversized
   * `condition_ref`, short-delivering token) the whole call reverts and
   * no escrows are created.
   *
   * `items.len()` must be `<= MAX_BATCH_SIZE` — see docs/adr/0012.
   */
  create_escrows: ({payer, items}: {payer: string, items: Array<CreateItem>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<u64>>>>

  /**
   * Construct and simulate a create_split_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Locks `amount` of `token` pulled from `payer` and holds it for `payee`.
   * `condition_ref` is bounded (docs/threat-model.md T10 and ROADMAP.md
   * Phase E5). `releaser` is the
   * address permitted to call `release`/`refund` on this escrow
   * (docs/adr/0002). `refund_after` is optional (docs/adr/0004).
   * `notify_payee` opts an implementing contract payee into
   * `on_escrow_released(escrow_id, amount)` (docs/adr/0005-release-callback).
   * The payer
   * must authorize creation, and the payee must also authorize if
   * `notify_payee` is true. `refund_to` is the optional refund
   * destination for a sponsored escrow where the funder (`payer`) is
   * not who should get the money back (docs/adr/0009): `None` means
   * `payer`; it may not be this contract's own address, and the
   * `payer`'s auth on this call covers it. `condition_ref` is stored
   * verbatim and is public on-chain forever (docs/threat-model.md T9):
   * pass an opaque id, never private or personal data. For M-of-N
   * releasers use `create_escrow_with_releasers`.
   *
   * This is a deposit path, so it is gated by t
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
   * Construct and simulate a create_escrow_with_releasers transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Same as `create_escrow`, but the escrow is settled by M-of-N
   * releasers instead of one address (docs/adr/0007): `threshold`
   * distinct addresses from `releasers` must authorize a settlement.
   * The set is stored at creation and cannot be changed afterwards —
   * there is no admin and no setter. Rejects an empty set, more than
   * 10 releasers, duplicate addresses, and a threshold of 0 or one
   * larger than the set.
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
   * Read-only solvency check for one token (issue #39): returns
   * `(balance, liabilities)`, where `balance` is this contract's current
   * balance of `token` and `liabilities` is the sum of `amount` over
   * every escrow in `token` that is still `Funded` (pooled escrows count
   * their funded total net of claimed refunds). The contract is solvent
   * for `token` exactly when `balance >= liabilities`.
   *
   * `liabilities` is maintained on-chain by every state change that
   * moves value — creation, `top_up` and `contribute` add, and
   * release/refund/cancel/`claim_refund` subtract — in the same
   * invocation, so it can never drift from the escrows themselves.
   * A token never used by this contract reports `0` liabilities.
   */
  solvency: ({token}: {token: string}, options?: MethodOptions) => Promise<AssembledTransaction<readonly [i128, i128]>>

  /**
   * Construct and simulate a contribute transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Adds `amount` to a pooled escrow from `payer` (issue #113,
   * docs/adr/0011). Permissionless — anyone may fund — but every
   * contribution:
   * - must be a positive amount (`InvalidAmount`);
   * - is accepted only while the escrow is `Funded` and the ledger
   * timestamp is strictly before the funding deadline
   * (`FundingDeadlinePassed` after it — late money can never change a
   * round's outcome);
   * - may not push the pooled total past the funding target
   * (`FundingTargetReached` — overfunding is rejected, not refunded);
   * - is pulled from `payer` under `payer.require_auth()` and verified
   * with the same exact balance-delta check as creation
   * (`BalanceMismatch` if the contract's balance didn't rise by
   * exactly `amount`);
   * - is recorded against `payer` only, accumulating across repeated
   * contributions and never touching other payers' records.
   * Accounting is updated only after the transfer is verified, so a
   * failed contribution records nothing (invariant I4).
   */
  contribute: ({escrow_id, payer, amount}: {escrow_id: u64, payer: string, amount: i128}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_pooled transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: the immutable funding config of a pooled escrow. The
   * aggregate funded amount is the escrow's `amount` from `get_escrow`;
   * a round is failed when `now >= funding_deadline` and `amount <
   * funding_target` (then `claim_refund` is open to each contributor).
   * Errors `NotPooled` on a non-pooled or unknown id.
   */
  get_pooled: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<PooledData>>>

  /**
   * Construct and simulate a claim_refund transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pull-based refund (issue #113, docs/adr/0011): pays `contributor`
   * exactly the amount recorded against that address, once. Available
   * only for a *failed* funding round — the funding deadline has passed
   * with the pooled total still below the target (`RefundNotOpen`
   * otherwise) — and only while the escrow has not been released
   * (`NotFunded` afterwards: released funds can never be claimed).
   * Each claim is O(1) work — no path iterates contributors — and its
   * own authorization: no one can claim on another contributor's
   * behalf (`NoContribution` for an address with no record), a second
   * claim fails `AlreadyRefunded`, and the order of claims can never
   * change anyone's entitlement. Checks-effects-interactions: the
   * `refunded` flag and the pooled total are written before the
   * transfer, and a failing transfer rolls the whole claim back.
   */
  claim_refund: ({escrow_id, contributor}: {escrow_id: u64, contributor: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a get_contribution transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Read-only: one contributor's record on a pooled escrow — the exact
   * amount they can claim back from a failed round, and whether it has
   * already been claimed. `None` means the address never contributed.
   * Errors `NotFound` on an unknown id and `NotPooled` on a
   * non-pooled escrow.
   */
  get_contribution: ({escrow_id, contributor}: {escrow_id: u64, contributor: string}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Option<Contribution>>>>

  /**
   * Construct and simulate a close_failed_round transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Closes a failed pooled round that had no contributions. A round with
   * contributions reaches the same terminal state on the final claim;
   * this permissionless path handles the zero-contribution case because
   * there is no contributor call that could otherwise close it.
   */
  close_failed_round: ({escrow_id}: {escrow_id: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<void>>>

  /**
   * Construct and simulate a create_pooled_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates a pooled escrow funded by many payers (issue #113,
   * docs/adr/0011). `creator` sets the deal — payee, token, releaser,
   * opaque `condition_ref`, an explicit `funding_target` (> 0) and a
   * `funding_deadline` (unix seconds, strictly in the future) — but
   * funds nothing at creation: `EscrowData.amount` starts at 0 and grows
   * as contributors call `contribute`. Release becomes possible only
   * once contributions reach the target exactly; if the deadline passes
   * first, the round has failed and every contributor pulls their own
   * recorded amount back with `claim_refund`. `creator` is stored as
   * the escrow's `payer` (co-authorization for `rotate_releaser` only)
   * and as the `refund_to` placeholder; no push refund path exists for
   * pooled escrows. No `refund_after`, no acceptance gate, no callback:
   * pooled settlement uses the stored releaser set and threshold.
   */
  create_pooled_escrow: ({creator, payee, token, funding_target, condition_ref, releaser, funding_deadline}: {creator: string, payee: string, token: string, funding_target: i128, condition_ref: string, releaser: string, funding_deadline: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_pooled_quorum_escrow transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Pooled-escrow variant settled by an M-of-N releaser set (issue #290).
   * Takes the same funding rules as `create_pooled_escrow`, with
   * `releasers`/`threshold` validated by the shared `check_releaser_set`;
   * a fully funded round requires `threshold` approvals through
   * `release_with_approvals`. Push refunds stay unavailable, so failed
   * rounds are still refunded per contributor with `claim_refund`.
   */
  create_pooled_quorum_escrow: ({creator, payee, token, funding_target, condition_ref, releasers, threshold, funding_deadline}: {creator: string, payee: string, token: string, funding_target: i128, condition_ref: string, releasers: Array<string>, threshold: u32, funding_deadline: u64}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a create_pooled_release_deadline transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Creates a pooled escrow with an optional release deadline (issue #288).
   * If `release_deadline` is set, it must be strictly after `funding_deadline`.
   * When the release deadline passes on a fully funded pool without release,
   * contributors may pull their contributions back with `claim_refund`,
   * ensuring that a lost releaser key does not lock pool funds forever.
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
   * Read-only accessor for everything stored about `escrow_id` — payer,
   * payee, token, amount, `condition_ref`, status, the releaser set with
   * its threshold, `refund_after`, `refund_to` and the optional fee
   * (`fee_recipient`/`fee_bps`, exactly as declared at creation). Exists
   * so payees and integrators can check who can settle, when, where a
   * refund goes and the exact fee before relying on a `Funded` escrow
   * (docs/adr/0004, threat model T8; docs/adr/0010). Errors on an
   * unknown id. Only `Funded` escrows have a full record: once settled it
   * is reclaimed (docs/adr/0013) and this returns `NotFound` — use
   * `get_status` for a settled id and the settlement event for its history.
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
   * `None`; use `get_status` for a settled id's terminal status. The
   * over-cap case returns `BatchTooLarge` before any persistent read.
   */
  get_escrows: ({ids}: {ids: Array<u64>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<Array<Option<EscrowData>>>>>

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
  import_from: ({source, source_escrow_id, data}: {source: string, source_escrow_id: u64, data: EscrowData}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

  /**
   * Construct and simulate a export_to_with_approvals transaction. Returns an `AssembledTransaction` object which will have a `result` field containing the result of the simulation. If this transaction changes contract state, you will need to call `signAndSend()` on the returned object.
   * Quorum counterpart of [`export_to`]. Every releaser in `approvers`
   * authorizes the exact invocation, at least the stored threshold must be
   * present, and the payer also authorizes the migration.
   */
  export_to_with_approvals: ({escrow_id, new_contract, approvers}: {escrow_id: u64, new_contract: string, approvers: Array<string>}, options?: MethodOptions) => Promise<AssembledTransaction<Result<u64>>>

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
        {allowed_tokens, pause_admin}: {allowed_tokens: Array<string>, pause_admin: string},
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
    return ContractClient.deploy({allowed_tokens, pause_admin}, options)
  }
  constructor(public readonly options: ContractClientOptions) {
    super(
      new ContractSpec([ "AAAAAAAAAe9SZWxlYXNlcyB0aGUgZXNjcm93IG9uIGEgc2lnbmVkIGF0dGVzdGF0aW9uIGZyb20gaXRzIHN0b3JlZAphdHRlc3Rlci4gQW55b25lIG1heSBzdWJtaXQgaXQg4oCUIHRoZSBzaWduYXR1cmUgaXMgdGhlIGF1dGhvcml0eSwKc28gbm8gYWRkcmVzcyBhdXRob3JpemVzIHRoaXMgY2FsbC4gVGhlIGVzY3JvdyBtdXN0IGJlIGBGdW5kZWRgCmFuZCBoYXZlIGFuIGF0dGVzdGVyOyBhIHBvb2xlZCBlc2Nyb3cgbXVzdCBiZSBmdWxseSBmdW5kZWQsIGxpa2UKYHJlbGVhc2VgLiBTZXR0bGVzIGV4YWN0bHkgbGlrZSBgcmVsZWFzZWAgKGZlZXMsIGNhbGxiYWNrLApyZWNvcmQgcmVjbGFpbSksIHNvIHRoZSBhdHRlc3RhdGlvbiBjYW5ub3QgYmUgdXNlZCB0d2ljZS4KCkRlbGliZXJhdGVseSAqKm5vdCoqIGdhdGVkIGJ5IHRoZSBlbWVyZ2VuY3kgcGF1c2UgKGRvY3MvYWRyLzAwMTEpOgpmdW5kcyBtdXN0IGFsd2F5cyBiZSBhYmxlIHRvIGxlYXZlIGFuIGV4aXN0aW5nIGVzY3Jvdy4AAAAAGHJlbGVhc2Vfd2l0aF9hdHRlc3RhdGlvbgAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAACXNpZ25hdHVyZQAAAAAAA+4AAABAAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAUhTYW1lIGFzIGBjcmVhdGVfZXNjcm93YCwgYnV0IHRoZSBlc2Nyb3cgYWxzbyByZWNvcmRzIGFuIG9wdGlvbmFsCmBhdHRlc3RlcmA6IGFuIGVkMjU1MTkgcHVibGljIGtleSB0aGF0IG1heSByZWxlYXNlIGl0IGxhdGVyIHdpdGggYQpzaWduZWQgb2ZmLWNoYWluIGF0dGVzdGF0aW9uIChgcmVsZWFzZV93aXRoX2F0dGVzdGF0aW9uYCkuIGBOb25lYAptZWFucyBubyBhdHRlc3RhdGlvbiBwYXRoIGV4aXN0cywgZXhhY3RseSBhcyBiZWZvcmUgdGhpcyBjaGFuZ2UuClRoZSBzdG9yZWQgcmVsZWFzZXIgaXMgdW5jaGFuZ2VkIGFuZCBjYW4gc3RpbGwgcmVsZWFzZSBhcyBub3JtYWwuAAAAG2NyZWF0ZV9lc2Nyb3dfd2l0aF9hdHRlc3RlcgAAAAAKAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAADHJlZnVuZF9hZnRlcgAAA+gAAAAGAAAAAAAAAAxub3RpZnlfcGF5ZWUAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAAAAAAIYXR0ZXN0ZXIAAAPoAAAD7gAAACAAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAA6VMZXRzIHRoZSBjdXJyZW50IGBwYXllZWAgcmVhc3NpZ24gZnV0dXJlIHBheW91dCByaWdodHMgdG8gYSBuZXcKYWRkcmVzcy4gT25seSB0aGUgY3VycmVudCBgcGF5ZWVgIG1heSBhdXRob3Jpc2UgdGhpcyDigJQgbm8gb25lCmVsc2UgKG5vdCB0aGUgcGF5ZXIsIG5vdCB0aGUgcmVsZWFzZXIpIGNhbiByZWRpcmVjdCB3aGVyZSBhCnJlbGVhc2Ugd2lsbCBnbyAoc2VlIGludmFyaWFudCBJMSBhbmQgZG9jcy90aHJlYXQtbW9kZWwubWQpLgoKUmVzdHJpY3Rpb25zOgotIE9ubHkgd2hpbGUgdGhlIGVzY3JvdyBpcyBgRnVuZGVkYCAobm8gZWZmZWN0IGFmdGVyIHJlbGVhc2Ugb3IKcmVmdW5kOyB0aGUgdHJhbnNmZXIgaXMgYSBwYXlvdXQtY2xhaW0gcmVhc3NpZ25tZW50LCBub3QgYW4KdW5kbyBvZiBhIHNldHRsZW1lbnQpLgotIGBuZXdfcGF5ZWVgIG1heSBub3QgYmUgdGhlIGNvbnRyYWN0J3Mgb3duIGFkZHJlc3MgKGl0IGNhbiBuZXZlcgpzaWduIHRvIGNsYWltIGZ1bmRzKSBvciB0aGUgYHBheWVyYCdzIGFkZHJlc3MgKHByZXZlbnRpbmcgYQpwYXllciBmcm9tIHVzaW5nIGEgY29sbHVkaW5nIHBheWVlIHRvIHJlZGlyZWN0IHRoZSBlc2Nyb3cgdG8KdGhlbXNlbHZlcykuCgpUaGlzIGhlbHBzIGEgcGF5ZWUgd2hvIGlzICpyb3RhdGluZyogdGhlaXIgd2FsbGV0IOKAlCBpdCBkb2VzIE5PVApoZWxwIGEgcGF5ZWUgd2hvIGhhcyBhbHJlYWR5ICpsb3N0KiB0aGVpciBrZXkgYW5kIGNhbiBubyBsb25nZXIKc2lnbjogdGhleSBjYW5ub3QgYXV0aG9yaXNlIHRoaXMgY2FsbC4gS2V5IGxvc3MgaXMgYW4gb3BlcmF0aW9uYWwKcmlzayB0aGUgcGF5ZWUgbXVzdCBtaXRpZ2F0ZSBvZmYtY2hhaW4gYmVmb3JlIGl0IGhhcHBlbnMuCgpFbWl0cyBhIGBwYXlfeGZlcmAgZXZlbnQgd2l0aCBgKGVzY3Jvd19pZCwgb2xkX3BheWVlLCBuZXdfcGF5ZWUpYC4AAAAAAAAOdHJhbnNmZXJfcGF5ZWUAAAAAAAMAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAADWN1cnJlbnRfcGF5ZWUAAAAAAAATAAAAAAAAAAluZXdfcGF5ZWUAAAAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA5dMZXRzIHRoZSBwYXllciB0YWtlIHRoZSBmdW5kcyBiYWNrICoqYmVmb3JlIHRoZSBwYXllZSBhY2NlcHRzKioKKGRvY3MvYWRyLzAwMTApOiByZXR1cm5zIHRoZSBlc2Nyb3dlZCBgYW1vdW50YCB0byBgcmVmdW5kX3RvYCAodGhlCmBwYXllcmAgdW5sZXNzIGEgc3BvbnNvciBkZXN0aW5hdGlvbiB3YXMgZml4ZWQgYXQgY3JlYXRpb24sIEFEUgowMDA5KSBhbmQgbWFya3MgdGhlIGVzY3JvdyBgQ2FuY2VsbGVkYC4gQWxsb3dlZCBvbmx5IHdoaWxlICoqYWxsKioKaG9sZDoKCi0gYHBheWVyYCBpcyB0aGUgZXNjcm93J3Mgc3RvcmVkIHBheWVyIGFuZCBhdXRob3JpemVzIHRoZSBjYWxsOwotIHRoZSBlc2Nyb3cgaXMgc3RpbGwgYEZ1bmRlZGAgKGBOb3RGdW5kZWRgIG90aGVyd2lzZSDigJQgbmV2ZXIgYWZ0ZXIKYSByZWxlYXNlLCByZWZ1bmQgb3IgZWFybGllciBjYW5jZWwpOwotIGl0IHdhcyBjcmVhdGVkIHdpdGggYHJlcXVpcmVzX2FjY2VwdGFuY2VgCihgQWNjZXB0YW5jZU5vdENvbmZpZ3VyZWRgIG90aGVyd2lzZSDigJQgd2l0aG91dCB0aGUgZ2F0ZSB0aGVyZSBpcwpubyBhY2NlcHRhbmNlIHN0ZXAgdG8gcmFjZSwgc28gbm8gY2FuY2VsIHdpbmRvdyBleGlzdHMpOwotIHRoZSBwYXllZSBoYXMgbm90IGFjY2VwdGVkIChgQWxyZWFkeUFjY2VwdGVkYCBvdGhlcndpc2UpLgoKVGhlIGRlc3RpbmF0aW9uIGlzIHJlYWQgZnJvbSBzdG9yYWdlLCBzbyBpbnZhcmlhbnQgSTEgaXMgdW5jaGFuZ2VkLgpQYXllZXM6IGRvIG5vdCByZWx5IG9uIGEgYHJlcXVpcmVzX2FjY2VwdGFuY2VgIGVzY3JvdyB1bnRpbCB5b3UKaGF2ZSBjYWxsZWQgYGFjY2VwdGAuIGBhY2NlcHRgIGFuZCBgY2FuY2VsYCByYWNlIG9uIG9uZSBsZWRnZXIKc3RhdGU6IHdoaWNoZXZlciBsYW5kcyBmaXJzdCB3aW5zIGFuZCB0aGUgb3RoZXIgZmFpbHMuAAAAAAZjYW5jZWwAAAAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAABXBheWVyAAAAAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAABABSZXR1cm5zIHRoZSBlc2Nyb3dlZCBgYW1vdW50YCB0byB0aGUgZXNjcm93J3MgYHJlZnVuZF90b2AgKHRoZQpgcGF5ZXJgIHVubGVzcyBhIGRpZmZlcmVudCBkZXN0aW5hdGlvbiB3YXMgZml4ZWQgYXQgY3JlYXRpb24g4oCUCmRvY3MvYWRyLzAwMDkpLiBTYW1lIHN0YXRlIHJ1bGUgYXMKYHJlbGVhc2VgIChvbmx5IHdoaWxlIGBGdW5kZWRgKSwgYnV0IHR3byBjYWxsZXJzIGFyZSBhdXRob3Jpc2VkOgoKLSB0aGUgZXNjcm93J3MgcmVsZWFzZXIgKGRvY3MvYWRyLzAwMDIpLCBhbHdheXM7IG9yCi0gKiphbnlvbmUqKiwgb25jZSBgcmVmdW5kX2FmdGVyYCBoYXMgYmVlbiByZWFjaGVkIOKAlCB0aGUgdGltZW91dApyZWZ1bmQgcGF0aCBmb3IgYSBsb3N0L3Vuc2lnbmFibGUgcmVsZWFzZXIga2V5IChkb2NzL2Fkci8wMDA0KTsgb3IKLSB0aGUgc3RvcmVkIHBheWVlLCBhdCBhbnkgdGltZSB3aGlsZSB0aGUgZXNjcm93IGlzIGBGdW5kZWRgLCBhcyBhCnZvbHVudGFyeSByZWZ1bmQgdGhhdCBlbWl0cyBgUGF5ZWVSZWZ1bmRlZGAgKEFEUiAwMDEwKS4KClRoZSBkZXN0aW5hdGlvbiBuZXZlciBjaGFuZ2VzOiB0aW1lb3V0IG9yIG5vdCwgZnVuZHMgb25seSBldmVyIGdvCnRvIHRoZSBzdG9yZWQgYHJlZnVuZF90b2AsIHdoaWNoIG5vIGNhbGxlciBjYW4gaW5mbHVlbmNlLiBXaXRoIG5vCmByZWZ1bmRfYWZ0ZXJgIHNldCwgYmVoYXZpb3VyIGlzIGlkZW50aWNhbCB0byBiZWZvcmUgdGhlIHRpbWVvdXQKZXhpc3RlZCDigJQgcmVsZWFzZXIgb25seS4gT24gYW4gTS1vZi1OIGVzY3JvdyB0aGUgcmVsZWFzZXIgcGF0aCBuZWVkcwphIHRocmVzaG9sZCBvZiAxOyBvdGhlcndpc2UgdXNlIGByZWZ1bmRfd2l0aF9hcHByb3ZhbHNgICh0aGUgdGltZW91dApwYXRoIHN0YXlzIG9wZW4gdG8gYW55b25lKS4KCkRlbGliZXJhdGVseSAqKm5vdCoqIGdhdGVkIGJ5IHRoZSBlbWVyZ2VuY3kgcGF1c2UgKGRvY3MvYWRyLzAwMTEpOgpwYXVzaW5nIG5ldyBkZXBvc2l0cyBtdXN0IG5ldmVyIHRyYXAgZnVuZHMgYWxyZWFkeSBlAAAABnJlZnVuZAAAAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA31Nb3ZlcyB0aGUgZXNjcm93ZWQgYGFtb3VudGAgdG8gYHBheWVlYC4gT25seSB0aGUgZXNjcm93J3MgcmVsZWFzZXIKbWF5IGNhbGwgdGhpcyDigJQgdGhlIGNvbnRyYWN0IGVuZm9yY2VzIFdITywgbmV2ZXIgV0hZIChBRFIgMDAwMSkuIE9uCmFuIE0tb2YtTiBlc2Nyb3cgdGhpcyBzaW5nbGUtY2FsbGVyIHBhdGggaXMgb25seSBhbGxvd2VkIHdoZW4gdGhlCnRocmVzaG9sZCBpcyAxOyBvdGhlcndpc2UgdXNlIGByZWxlYXNlX3dpdGhfYXBwcm92YWxzYC4KCkRlbGliZXJhdGVseSAqKm5vdCoqIGdhdGVkIGJ5IGByZWZ1bmRfYWZ0ZXJgIChkb2NzL2Fkci8wMDA0KTogYWZ0ZXIKdGhlIGRlYWRsaW5lIHRoZSByZWxlYXNlciBjYW4gc3RpbGwgcmVsZWFzZSwgcmFjaW5nIGFueSB0aW1lb3V0CnJlZnVuZCDigJQgd2hvZXZlciBsYW5kcyBmaXJzdCB3aW5zIGFuZCB0aGUgb3RoZXIgZmFpbHMgYE5vdEZ1bmRlZGAuCgpBbHNvIGRlbGliZXJhdGVseSAqKm5vdCoqIGdhdGVkIGJ5IHRoZSBlbWVyZ2VuY3kgcGF1c2UKKGRvY3MvYWRyLzAwMTEpOiBmdW5kcyBtdXN0IGFsd2F5cyBiZSBhYmxlIHRvIGxlYXZlIGFuIGV4aXN0aW5nCmVzY3Jvdywgd2hhdGV2ZXIgc3RhdGUgbmV3IGRlcG9zaXRzIGFyZSBpbi4KSWYgdGhlIGVzY3JvdyB3YXMgY3JlYXRlZCB3aXRoIGEgZmVlIChkb2NzL2Fkci8wMDEwKSwgdGhlIGZlZSBjb21lcwpvZmYgdGhlIHRvcCDigJQgYOKMimFtb3VudCDDlyBmZWVfYnBzIMO3IDEwIDAwMOKMi2AgZ29lcyB0byBgZmVlX3JlY2lwaWVudGAsCnRoZSBleGFjdCByZW1haW5kZXIgdG8gYHBheWVlYCwgc28gdGhlIHR3byB0cmFuc2ZlcnMgYWx3YXlzIHN1bSB0bwp0aGUgZXNjcm93ZWQgYGFtb3VudGAuIE5vIGZlZSBpcyBldmVyIHRha2VuIG9uIGByZWZ1bmRgLgAAAAAAAAdyZWxlYXNlAAAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAABABTZXR0bGVzIG1hbnkgZXNjcm93cyBpbiBvbmUgdHJhbnNhY3Rpb24gKGlzc3VlICMyOSwgZG9jcy9hZHIvMDAxMikg4oCUCnRoZSBmYXN0IHBhdGggZm9yIHRocmVhdCBtb2RlbCBUMSdzICJyYWNlIHRoZSBhdHRhY2tlciIgcmVzcG9uc2UgYW5kCmZvciBoaWdoLXZvbHVtZSBpbnRlZ3JhdG9ycy4gRWFjaCBgKGVzY3Jvd19pZCwgYWN0aW9uKWAgaXMgY2hlY2tlZApleGFjdGx5IGxpa2UgdGhlIHNpbmdsZS1lc2Nyb3cgZW50cnkgcG9pbnQgaXQgbWlycm9yczoKCi0gYFJlbGVhc2VgOiBgY2FsbGVyYCBtdXN0IGJlIGEgcmVsZWFzZXIgb2YgdGhhdCBlc2Nyb3cgd2l0aAp0aHJlc2hvbGQgMSwgdGhlIGVzY3JvdyBtdXN0IGJlIGBGdW5kZWRgLCBhIHBvb2xlZCBlc2Nyb3cgbXVzdCBiZQpmdWxseSBmdW5kZWQsIGFuZCBgcmVsZWFzZV9ub3RfYmVmb3JlYC9wYXllZSBhY2NlcHRhbmNlIGFwcGx5LgotIGBSZWZ1bmRgOiBwb29sZWQgZXNjcm93cyBhcmUgcmVqZWN0ZWQ7IGBjYWxsZXJgIG1heSBiZSB0aGUgc3RvcmVkCnBheWVlIGZvciBhIHZvbHVudGFyeSByZWZ1bmQsIG9yIG11c3QgYmUgYSByZWxlYXNlciAodGhyZXNob2xkIDEpCnVubGVzcyBgcmVmdW5kX2FmdGVyYCBoYXMgcGFzc2VkLCBpbiB3aGljaCBjYXNlIGFueW9uZSBtYXkgcmVmdW5kIOKAlAphbHdheXMgdG8gdGhlIHN0b3JlZCBgcmVmdW5kX3RvYC4KCmBjYWxsZXJgIGF1dGhvcml6ZXMgdGhlIHdob2xlIGJhdGNoIG9uY2UuIFBlci1vcCBhdXRob3JpdHkgY29tZXMKb25seSBmcm9tIGVhY2ggZXNjcm93J3Mgb3duIHN0b3JlZCByZWxlYXNlciBzZXQsIHNvIGEgYmF0Y2ggY2FuIG5ldmVyCnNldHRsZSBhbiBlc2Nyb3cgd2hvc2UgcmVsZWFzZXIgaXMgc29tZW9uZSBlbHNlOiB0aGF0IG9wIHJldHVybnMKYFVuYXV0aG9yaXplZGAgYW5kIHRvdWNoZXMgbm90aGluZy4KCioqQmVzdC1lZmZvcnQgd2l0aCBwZXItb3AgcmVzdWx0czoqKiB0aGUgcmV0dXJuZWQgdmVjdG9yIGhhcyBvbmUKZW50cnkgcGVyIGlucHV0IG9wLCBpbiBpbnB1dCBvAAAAC3NldHRsZV9tYW55AAAAAAIAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAADb3BzAAAAA+oAAAPtAAAAAgAAAAYAAAfQAAAADFNldHRsZUFjdGlvbgAAAAEAAAPpAAAD6gAAA+kAAAACAAAAAwAAAAM=",
        "AAAAAAAAASdSZXR1cm5zIHRoZSBlc2Nyb3dlZCBgYW1vdW50YCB0byBgcmVmdW5kX3RvYCBvbiBiZWhhbGYgb2YgYW4gTS1vZi1OCnJlbGVhc2VyIHNldCAoZG9jcy9hZHIvMDAwNykuIFNhbWUgYXBwcm92YWwgcnVsZXMgYXMKYHJlbGVhc2Vfd2l0aF9hcHByb3ZhbHNgLiBUaGUgdGltZW91dCByZWZ1bmQgcGF0aCBpbiBgcmVmdW5kYCBzdGF5cwphdmFpbGFibGUgYXMgd2VsbDogb25jZSBgcmVmdW5kX2FmdGVyYCBwYXNzZXMsIGFueW9uZSBjYW4gcmV0dXJuIHRoZQpmdW5kcyB0byB0aGUgcGF5ZXIgd2l0aG91dCBhcHByb3ZhbHMuAAAAABVyZWZ1bmRfd2l0aF9hcHByb3ZhbHMAAAAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAlhcHByb3ZlcnMAAAAAAAPqAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAZFNb3ZlcyB0aGUgZXNjcm93ZWQgYGFtb3VudGAgdG8gYHBheWVlYCBvbiBiZWhhbGYgb2YgYW4gTS1vZi1OCnJlbGVhc2VyIHNldCAoZG9jcy9hZHIvMDAwNykuIEV2ZXJ5IGFkZHJlc3MgaW4gYGFwcHJvdmVyc2AgbXVzdCBiZSBhCnJlbGVhc2VyLCBhcHBlYXIgYXQgbW9zdCBvbmNlLCBhbmQgYXV0aG9yaXplIHRoaXMgZXhhY3QgaW52b2NhdGlvbjsKYXQgbGVhc3QgYHRocmVzaG9sZGAgZGlzdGluY3QgYXBwcm92ZXJzIGFyZSByZXF1aXJlZC4gQXBwcm92YWxzIGFyZQpub3Qgc3RvcmVkIGJldHdlZW4gY2FsbHMsIHNvIHRoZXJlIGlzIG5vdGhpbmcgdG8gY2xlYXIgb24gc2V0dGxlbWVudAphbmQgbm8gYXBwcm92YWwgdG8gcmVwbGF5IOKAlCBhIHNldHRsZWQgZXNjcm93IGZhaWxzIGBOb3RGdW5kZWRgLgAAAAAAABZyZWxlYXNlX3dpdGhfYXBwcm92YWxzAAAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAlhcHByb3ZlcnMAAAAAAAPqAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAIJNb3ZlcyBhbiBhY3RpdmUgcmVmdW5kIGRlYWRsaW5lIGxhdGVyIHdpdGggdGhlIHBheWVyJ3MgYW5kIHRoZQpzaW5nbGUgcmVsZWFzZXIncyBjb25zZW50LiBRdW9ydW0gZXNjcm93cyB1c2UgdGhlaXIgdGhyZXNob2xkIHBhdGguAAAAAAATZXh0ZW5kX3JlZnVuZF9hZnRlcgAAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAxuZXdfZGVhZGxpbmUAAAAGAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAKdTZW1hbnRpYyB2ZXJzaW9uIG9mIHRoaXMgY29udHJhY3QgaW50ZXJmYWNlIGFuZCBiZWhhdmlvci4KQnVpbGQgcHJvdmVuYW5jZSBpcyBhdmFpbGFibGUgc2VwYXJhdGVseSBpbiB0aGUgV0FTTSBjb250cmFjdAptZXRhZGF0YSAoYGdpdF9zaGFgIGFuZCBgc29yb2Jhbl9zZGtfdmVyc2lvbmApLgAAAAAHdmVyc2lvbgAAAAAAAAAAAQAAABA=",
        "AAAAAAAAAj5TZXRzIHRoZSBpbW11dGFibGUgdG9rZW4gYWxsb3dsaXN0IGF0IGRlcGxveW1lbnQuIEFuIGVtcHR5IGxpc3QKcHJlc2VydmVzIHRoZSBsZWdhY3kgYmVoYXZpb3IgYW5kIGFsbG93cyBhbnkgdG9rZW4gYWRkcmVzcy4KCkFsc28gc3RvcmVzIHRoZSBzaW5nbGUgYWRkcmVzcyBwZXJtaXR0ZWQgdG8gYHBhdXNlYC9gdW5wYXVzZWAKKGRvY3MvYWRyLzAwMTEpLiBUaGVyZSBpcyBubyBzZXR0ZXIsIHNvIHRoZSBjdXN0b2RpYW4gY2Fubm90IGJlCmNoYW5nZWQgYWZ0ZXIgZGVwbG95bWVudCDigJQgYSBuZXcgY3VzdG9kaWFuIG1lYW5zIGEgbmV3IGRlcGxveW1lbnQuCk5vIGF1dGggaXMgcmVxdWlyZWQgaGVyZTogdGhlIGNvbnN0cnVjdG9yIHJ1bnMgYXMgcGFydCBvZiBkZXBsb3lpbmcKdGhlIGluc3RhbmNlLCBiZWZvcmUgYW55IGNhbGxlciBleGlzdHMuCgpUaGUgY3VzdG9kaWFuIGlzIGRlbGliZXJhdGVseSB3ZWFrOiBpdHMgb25seSBwb3dlciBpcyB0byByZWZ1c2UKKipuZXcqKiBkZXBvc2l0cy4gSXQgY2Fubm90IHJlbGVhc2UsIHJlZnVuZCwgZWRpdCBhbiBlc2Nyb3csIG9yCnVwZ3JhZGUgYW55dGhpbmcuAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAIAAAAAAAAADmFsbG93ZWRfdG9rZW5zAAAAAAPqAAAAEwAAAAAAAAALcGF1c2VfYWRtaW4AAAAAEwAAAAA=",
        "AAAAAAAAAitSZWFkLW9ubHk6IHRoZSBpbW11dGFibGUgdG9rZW4gYWxsb3dsaXN0IGZpeGVkIGF0IGRlcGxveW1lbnQKKGlzc3VlICMyOTkpLiBBbiAqKmVtcHR5KiogbGlzdCBtZWFucyBhbnkgdG9rZW4gaXMgYWNjZXB0ZWQg4oCUIHRoZQpsZWdhY3kgYmVoYXZpb3IuIEludGVncmF0b3JzIHNob3VsZCB2ZXJpZnkgdGhpcyBvbi1jaGFpbiBpbnN0ZWFkIG9mCnRydXN0aW5nIGRlcGxveW1lbnQgbm90ZXM6IHRoZXJlIGlzIG5vIHNldHRlciwgc28gb25lIHJlYWQgYW5zd2Vycwp0aGUgcXVlc3Rpb24gZm9yIHRoZSBsaWZldGltZSBvZiB0aGUgaW5zdGFuY2UuCgpUb3RhbCBieSBkZXNpZ246IGFuIGluc3RhbmNlIHdob3NlIGFsbG93bGlzdCBrZXkgaXMgYWJzZW50IHJldHVybnMKYW4gZW1wdHkgbGlzdCByYXRoZXIgdGhhbiB0cmFwcGluZy4gVGhpcyBXQVNNIGNhbm5vdCByZWFjaCB0aGF0CnN0YXRlICh0aGUgY29uc3RydWN0b3IgYWx3YXlzIHdyaXRlcyB0aGUga2V5KSwgYnV0IGEgZnV0dXJlCm1pZ3JhdGlvbiBvciBhIGRpZmZlcmVudGx5LWluaXRpYWxpc2VkIGluc3RhbmNlIGNhbi4AAAAAEmdldF9hbGxvd2VkX3Rva2VucwAAAAAAAAAAAAEAAAPqAAAAEw==",
        "AAAAAAAAAMhPbmUtdGltZSBjb25maWd1cmF0aW9uIGZvciBhIG5ldyBkZXBsb3ltZW50J3MgdHJ1c3RlZCBtaWdyYXRpb24Kc291cmNlcy4gSXQgaXMgc2VwYXJhdGUgZnJvbSBgX19jb25zdHJ1Y3RvcmAgdG8gcHJlc2VydmUgdGhlIGV4aXN0aW5nCmNvbnN0cnVjdG9yIEFCSSBvbiBTb3JvYmFuLCBhbmQgYmVjb21lcyBpbW11dGFibGUgYWZ0ZXIgdGhpcyBjYWxsLgAAABtjb25maWd1cmVfbWlncmF0aW9uX3NvdXJjZXMAAAAAAgAAAAAAAAAFYWRtaW4AAAAAAAATAAAAAAAAAAdzb3VyY2VzAAAAA+oAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAftCbG9ja3MgbmV3IGRlcG9zaXRzIChgY3JlYXRlX2VzY3Jvd2AgYW5kIGl0cyB2YXJpYW50cywKYGNyZWF0ZV9wb29sZWRfZXNjcm93YCwgYHRvcF91cGAgYW5kIGBjb250cmlidXRlYCkgdW50aWwgYHVucGF1c2VgCmlzIGNhbGxlZC4gQ2FsbGFibGUgb25seSBieSB0aGUgY3VzdG9kaWFuCnNldCBhdCBkZXBsb3ltZW50LCB3aGljaCBtdXN0IHNpZ24gdGhpcyBjYWxsIChkb2NzL2Fkci8wMDExKS4gRW1pdHMKYSBgUGF1c2VkYCBldmVudCBjYXJyeWluZyB0aGF0IGFkZHJlc3MuCgpEZWxpYmVyYXRlbHkgaGFzIG5vIGVmZmVjdCBvbiBtb25leSBhbHJlYWR5IGVzY3Jvd2VkOiBgcmVsZWFzZWAsCmByZWZ1bmRgLCB0aGUgdGltZW91dCByZWZ1bmQgYW5kIGBjbGFpbV9yZWZ1bmRgIGRvIG5vdCByZWFkIHRoZQpmbGFnLCBzbyBhIHBhdXNlIGNhbiBuZXZlciBsb2NrIGV4aXN0aW5nIGZ1bmRzLiBFcnJvcnMKYEFscmVhZHlQYXVzZWRgIGlmIHRoZSBjb250cmFjdCBpcyBhbHJlYWR5IHBhdXNlZC4AAAAABXBhdXNlAAAAAAAAAQAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAUNSZS1vcGVucyBuZXcgZGVwb3NpdHMuIFNhbWUgYXV0aCBhcyBgcGF1c2VgIOKAlCBvbmx5IHRoZSBjdXN0b2RpYW4Kc2V0IGF0IGRlcGxveW1lbnQuIEVtaXRzIGFuIGBVbnBhdXNlZGAgZXZlbnQuIEVycm9ycyBgTm90UGF1c2VkYCBpZgp0aGUgY29udHJhY3QgaXNuJ3QgcGF1c2VkLgoKVW5wYXVzaW5nIGlzIG5vdCB0aW1lbG9ja2VkIG9uIHB1cnBvc2UgKGRvY3MvYWRyLzAwMTEpOiBpdCByZXN0b3Jlcwpub3JtYWwgb3BlcmF0aW9uIGFuZCBjYW5ub3QgdG91Y2ggYSBzaW5nbGUgZXNjcm93LCBzbyBkZWxheWluZyBpdAp3b3VsZCBvbmx5IGRlbGF5IHJlY292ZXJ5LgAAAAAHdW5wYXVzZQAAAAABAAAAAAAAAAZjYWxsZXIAAAAAABMAAAABAAAD6QAAAAIAAAAD",
        "AAAAAAAAAJ5SZWFkLW9ubHk6IGlzIHRoZSBlbWVyZ2VuY3kgcGF1c2UgY3VycmVudGx5IGJsb2NraW5nIG5ldyBkZXBvc2l0cz8KU2F5cyBub3RoaW5nIGFib3V0IGV4aXN0aW5nIGVzY3Jvd3Mg4oCUIGByZWxlYXNlYC9gcmVmdW5kYCB3b3JrIGVpdGhlcgp3YXkgKGRvY3MvYWRyLzAwMTEpLgAAAAAACWlzX3BhdXNlZAAAAAAAAAAAAAABAAAAAQ==",
        "AAAAAAAAAPdSZWFkLW9ubHk6IHRoZSBjdXN0b2RpYW4gYWRkcmVzcyB0aGF0IG1heSBgcGF1c2VgL2B1bnBhdXNlYCwgc28KaW50ZWdyYXRvcnMgY2FuIHZlcmlmeSB3aG8gaG9sZHMgdGhlIHJvbGUgd2l0aG91dCB0cnVzdGluZyBkb2NzCihkb2NzL2Fkci8wMDExKS4gYE5vbmVgIG9ubHkgZm9yIGFuIGluc3RhbmNlIGRlcGxveWVkIHdpdGhvdXQgYQpjb25zdHJ1Y3Rvciwgd2hpY2ggdGhpcyBjb250cmFjdCdzIFdBU00gZG9lcyBub3QgYWxsb3cuAAAAAA9nZXRfcGF1c2VfYWRtaW4AAAAAAAAAAAEAAAPoAAAAEw==",
        "AAAABQAAAIhFbWl0dGVkIGJ5IGBwYXVzZWAgKGRvY3MvYWRyLzAwMTEpLiBDYXJyaWVzIHRoZSBjdXN0b2RpYW4gdGhhdCBmbGlwcGVkCnRoZSBmbGFnIHNvIGludGVncmF0b3JzIGFuZCBtb25pdG9yaW5nIGNhbiByZWFjdCB3aXRob3V0IHBvbGxpbmcuAAAAAAAAAAZQYXVzZWQAAAAAAAEAAAAGcGF1c2VkAAAAAAABAAAAAAAAAAVhZG1pbgAAAAAAABMAAAABAAAAAg==",
        "AAAAAgAAAAAAAAAAAAAAB0RhdGFLZXkAAAAAEQAAAAEAAAAAAAAABkVzY3JvdwAAAAAAAQAAAAYAAAAAAAAAAAAAAAZOZXh0SWQAAAAAAAEAAAAAAAAABlN0YXR1cwAAAAAAAQAAAAYAAAAAAAAAAAAAAA1BbGxvd2VkVG9rZW5zAAAAAAAAAAAAAHpUaGUgb25lIGFkZHJlc3MgYWxsb3dlZCB0byBgcGF1c2VgL2B1bnBhdXNlYCDigJQgc2V0IG9uY2UgYnkKYF9fY29uc3RydWN0b3JgLCBuZXZlciBjaGFuZ2VhYmxlIGFmdGVyd2FyZHMgKGRvY3MvYWRyLzAwMTEpLgAAAAAAClBhdXNlQWRtaW4AAAAAAAAAAABxVGhlIGVtZXJnZW5jeS1wYXVzZSBmbGFnLiBBYnNlbnQvZmFsc2UgPSBub3JtYWwgb3BlcmF0aW9uOyBvbmx5IHRoZQpkZXBvc2l0IGVudHJ5IHBvaW50cyByZWFkIGl0IChkb2NzL2Fkci8wMDExKS4AAAAAAAAGUGF1c2VkAAAAAAABAAAAr1Bvb2xlZCBlc2Nyb3dzIG9ubHkgKGlzc3VlICMxMTMpOiBpbW11dGFibGUgZnVuZGluZyBjb25maWcuClNvcm9iYW4gZW5jb2RlcyBlbnVtIHZhcmlhbnRzIGJ5IG5hbWUsIHNvIGFwcGVuZGluZyB0aGVzZSB0d28KdmFyaWFudHMgZG9lcyBub3QgZGlzdHVyYiBhbnkgZXhpc3Rpbmcgc3RvcmFnZSBlbnRyeS4AAAAABlBvb2xlZAAAAAAAAQAAAAYAAAABAAAAPVBvb2xlZCBlc2Nyb3dzIG9ubHkgKGlzc3VlICMxMTMpOiBvbmUgcmVjb3JkIHBlciBjb250cmlidXRvci4AAAAAAAAMQ29udHJpYnV0aW9uAAAAAgAAAAYAAAATAAAAAQAAAMBJc3N1ZSAjMzk6IHRvdGFsIG91dHN0YW5kaW5nIGxpYWJpbGl0eSBmb3Igb25lIHRva2VuLCBpLmUuIHRoZSBzdW0Kb2YgYGFtb3VudGAgb3ZlciBldmVyeSBlc2Nyb3cgaW4gdGhhdCB0b2tlbiB3aG9zZSBzdGF0dXMgaXMKYEZ1bmRlZGAuIEFwcGVuZGVkIGxhc3QsIHNvIGV4aXN0aW5nIGVudHJpZXMga2VlcCB0aGVpciBlbmNvZGluZy4AAAAJTGlhYmlsaXR5AAAAAAAAAQAAABMAAAABAAAAPlN0cmVhbWVkIGVzY3Jvd3Mgb25seSAoaXNzdWUgIzQ0KTogaW1tdXRhYmxlIHZlc3Rpbmcgc2NoZWR1bGUuAAAAAAAHVmVzdGluZwAAAAABAAAABgAAAAEAAABCU3RyZWFtZWQgZXNjcm93cyBvbmx5IChpc3N1ZSAjNDQpOiB0b3RhbCBwYWlkIHRvIHRoZSBwYXllZSBzbyBmYXIuAAAAAAAJV2l0aGRyYXduAAAAAAAAAQAAAAYAAAABAAAAPVN0cmVhbWVkIGVzY3Jvd3Mgb25seSAoaXNzdWUgIzQ0KTogaW1tdXRhYmxlIG9yaWdpbmFsIGFtb3VudC4AAAAAAAALVG90YWxBbW91bnQAAAAAAQAAAAYAAAABAAAAc09wdGlvbmFsIGNyZWF0aW9uIGlkZW1wb3RlbmN5IGluZGV4OiBvbmUgZXNjcm93IGlkIHBlciBgKHBheWVyLApjb25kaXRpb25fcmVmKWAgd2hpbGUgdGhlIGluZGV4IGVudHJ5IHJlbWFpbnMgbGl2ZS4AAAAACVVuaXF1ZVJlZgAAAAAAAAIAAAATAAAAEAAAAAEAAAA0SXNzdWUgIzExNTogYSByZWN1cnJpbmcgZnVuZGluZyBzY2hlZHVsZSAoQURSIDAwMTUpLgAAABFSZWN1cnJpbmdTY2hlZHVsZQAAAAAAAAEAAAAGAAAAAAAAACVJc3N1ZSAjMTE1OiBuZXh0IHNjaGVkdWxlIGlkIGNvdW50ZXIuAAAAAAAADk5leHRTY2hlZHVsZUlkAAAAAAAAAAAARUNvbnRyYWN0IGFkZHJlc3NlcyB0aGF0IHRoaXMgZGVwbG95bWVudCBhY2NlcHRzIGFzIG1pZ3JhdGlvbiBzb3VyY2VzLgAAAAAAABdUcnVzdGVkTWlncmF0aW9uU291cmNlcwAAAAAAAAAAQVdoZXRoZXIgdGhlIG9uZS10aW1lIG1pZ3JhdGlvbi1zb3VyY2UgY29uZmlndXJhdGlvbiBoYXMgYmVlbiBzZXQuAAAAAAAAGk1pZ3JhdGlvblNvdXJjZXNDb25maWd1cmVkAAA=",
        "AAAABQAAACVFbWl0dGVkIGJ5IGB1bnBhdXNlYCAoZG9jcy9hZHIvMDAxMSkuAAAAAAAAAAAAAAhVbnBhdXNlZAAAAAEAAAAIdW5wYXVzZWQAAAABAAAAAAAAAAVhZG1pbgAAAAAAABMAAAABAAAAAg==",
        "AAAAAQAAAHJPbmUgZW50cnkgb2YgYSBgY3JlYXRlX2VzY3Jvd3NgIGJhdGNoLiBNaXJyb3JzIHRoZSBzaW5nbGUtZXNjcm93CmNyZWF0aW9uIHBhcmFtZXRlcnMgbWludXMgdGhlIGJhdGNoLXdpZGUgYHBheWVyYC4AAAAAAAAAAAAKQ3JlYXRlSXRlbQAAAAAABgAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAV0b2tlbgAAAAAAABM=",
        "AAAAAQAAAAAAAAAAAAAACkVzY3Jvd0RhdGEAAAAAABIAAAA1TGVkZ2VyIHRpbWVzdGFtcCBhdCB3aGljaCB0aGUgcGF5ZWUgYWNjZXB0ZWQsIGlmIGFueS4AAAAAAAALYWNjZXB0ZWRfYXQAAAAD6AAAAAYAAAAAAAAABmFtb3VudAAAAAAACwAAAMVPcHRpb25hbCBhdHRlc3RlciBrZXkgKGVkMjU1MTkgcHVibGljIGtleSkgZm9yIGF0dGVzdGF0aW9uLWJhc2VkCnJlbGVhc2UgKFBoYXNlIEU1LCBpc3N1ZSAjNDIpLiBgTm9uZWAgbWVhbnMgdGhlIGVzY3JvdyBjYW4gb25seQpiZSByZWxlYXNlZCBieSBpdHMgcmVsZWFzZXIocykuIFNldCBvbmNlIGF0IGNyZWF0aW9uLCBuZXZlcgpjaGFuZ2VkLgAAAAAAAAhhdHRlc3RlcgAAA+gAAAPuAAAAIAAAATpPcGFxdWUgY2FsbGVyLXN1cHBsaWVkIHJlZmVyZW5jZSB0aGUgY29udHJhY3Qgc3RvcmVzIGJ1dCBuZXZlcgppbnRlcnByZXRzIChkb2NzL2Fkci8wMDAxKS4gVGhpcyBmaWVsZCBpcyAqKnB1YmxpYyBvbi1jaGFpbiBmb3JldmVyKiosCmxpa2UgdGhlIHJlc3Qgb2YgYEVzY3Jvd0RhdGFgIChkb2NzL3RocmVhdC1tb2RlbC5tZCBUOSk6IG5ldmVyIHB1dApwcml2YXRlLCBwZXJzb25hbCBvciBzZW5zaXRpdmUgZGF0YSBoZXJlLiBQYXNzIGFuIG9wYXF1ZSwgbWVhbmluZ2xlc3MKaWQgc3VjaCBhcyBhIFVVSUQgb3IgYW4gaW50ZXJuYWwgcmVjb3JkIGlkLgAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAp0ZlZSByYXRlIGluIGJhc2lzIHBvaW50cyBvZiBgYW1vdW50YCAoY2FwcGVkIGF0IFtgTUFYX0ZFRV9CUFNgXQo9IDEwICUpLCB0YWtlbiBvbmNlIGF0IHJlbGVhc2UsIHJvdW5kZWQgKipkb3duKiogd2l0aCB0aGUKcmVtYWluZGVyIHRvIHRoZSBwYXllZSDigJQgc2VlIGRvY3MvYWRyLzAwMTAuAAAAAAdmZWVfYnBzAAAAA+gAAAAEAAABe09wdGlvbmFsIHByb3RvY29sIGZlZSByZWNpcGllbnQsIHNldCBvbmNlIGF0IGBjcmVhdGVfZXNjcm93YCB0aW1lCmFuZCBwYWlkIGF0IHJlbGVhc2UgKG5ldmVyIG9uIHJlZnVuZCkg4oCUIHNlZSBkb2NzL2Fkci8wMDEwLiBTdG9yZWQKYXMgb25lIChyZWNpcGllbnQsIGJwcykgcGFpciBpbiB0d28gZmllbGRzIHNvIGJvdGggYXJlIGFsd2F5cyBzZXQKdG9nZXRoZXIgb3Igbm90IGF0IGFsbCAoY3JlYXRpb24tdGltZSBydWxlLCBgSW52YWxpZEZlZWAKb3RoZXJ3aXNlKS4gYE5vbmVgICh3aXRoIG5vIGJwcykgbWVhbnMgbm8gZmVlOiB0aGUgcGF5ZWUgcmVjZWl2ZXMKdGhlIGZ1bGwgYGFtb3VudGAsIGV4YWN0bHkgYXMgYmVmb3JlIHRoaXMgZmllbGQgZXhpc3RlZC4AAAAADWZlZV9yZWNpcGllbnQAAAAAAAPoAAAAEwAAAIZJZiB0cnVlLCBpbnZva2UgdGhlIGNvbnRyYWN0IHBheWVlJ3MgYG9uX2VzY3Jvd19yZWxlYXNlZGAgaG9vayBhZnRlcgp0aGUgcGF5b3V0IHRyYW5zZmVyLiBBIGZhaWxlZCBjYWxsYmFjayByZXZlcnRzIHRoZSB3aG9sZSByZWxlYXNlLgAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAABXBheWVlAAAAAAAAEwAAAEdEaXJlY3QgcmVsZWFzZSByZWNpcGllbnRzOyBvcmRpbmFyeSBlc2Nyb3dzIHN0b3JlIG9uZSAxMCwwMDAtYnBzIHNoYXJlLgAAAAAGcGF5ZWVzAAAAAAPqAAAH0AAAAApQYXllZVNoYXJlAAAAAAB6VGhlIGZ1bmRlcjogYXV0aG9yaXNlcyBhbmQgcGF5cyBmb3IgdGhlIGVzY3JvdyBhdCBjcmVhdGlvbi4gQWxzbwp0aGUgcmVmdW5kIGRlc3RpbmF0aW9uIHVubGVzcyBgcmVmdW5kX3RvYCBzYXlzIG90aGVyd2lzZS4AAAAAAAVwYXllcgAAAAAAABMAAADFT3B0aW9uYWwgZGVhZGxpbmUgKHVuaXggc2Vjb25kcykgYWZ0ZXIgd2hpY2ggYHJlZnVuZGAgb3BlbnMgdG8KYW55b25lIOKAlCBzdGlsbCBvbmx5IHRvIGByZWZ1bmRfdG9gLiBgTm9uZWAgbWVhbnMgbm8gdGltZW91dCwKYmVoYXZpb3VyIGlkZW50aWNhbCB0byBiZWZvcmUgdGhpcyBmaWVsZCBleGlzdGVkIOKAlCBzZWUgZG9jcy9hZHIvMDAwNC4AAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAADhV2hlcmUgKipldmVyeSoqIHJlZnVuZCBwYXRoIChyZWxlYXNlciwgdGltZW91dCkgc2VuZHMgdGhlIGZ1bmRzLgpGaXhlZCBhdCBjcmVhdGlvbiB1bmRlciB0aGUgZnVuZGVyJ3MgYXV0aCBhbmQgbmV2ZXIgY2hvc2VuIGF0CnBheW91dCwgc28gaW52YXJpYW50IEkxIGhvbGRzOyBkZWZhdWx0cyB0byBgcGF5ZXJgIHdoZW4gb21pdHRlZCBhdApjcmVhdGlvbiDigJQgc2VlIGRvY3MvYWRyLzAwMDkuAAAAAAAACXJlZnVuZF90bwAAAAAAABMAAAA2RWFybGllc3QgbGVkZ2VyIHRpbWVzdGFtcCBhdCB3aGljaCByZWxlYXNlIGlzIGFsbG93ZWQuAAAAAAAScmVsZWFzZV9ub3RfYmVmb3JlAAAAAAPoAAAABgAAAL1BZGRyZXNzZXMgcGVybWl0dGVkIHRvIHNldHRsZSB0aGlzIGVzY3JvdyDigJQgc2VlIGRvY3MvYWRyLzAwMDIgZm9yIHRoZQpwZXItZXNjcm93IHJlbGVhc2VyLCBhbmQgZG9jcy9hZHIvMDAwNyBmb3IgTS1vZi1OIHNldHMuIEEgcGxhaW4Kc2luZ2xlLXJlbGVhc2VyIGVzY3JvdyBzdG9yZXMgZXhhY3RseSBvbmUgZW50cnkgaGVyZS4AAAAAAAAJcmVsZWFzZXJzAAAAAAAD6gAAABMAAAA5V2hldGhlciByZWxlYXNlIHJlcXVpcmVzIHRoZSBwYXllZSdzIGV4cGxpY2l0IGFjY2VwdGFuY2UuAAAAAAAAE3JlcXVpcmVzX2FjY2VwdGFuY2UAAAAAAQAAAAAAAAAGc3RhdHVzAAAAAAfQAAAADEVzY3Jvd1N0YXR1cwAAALpIb3cgbWFueSAqZGlzdGluY3QqIGFkZHJlc3NlcyBmcm9tIGByZWxlYXNlcnNgIG11c3QgYXV0aG9yaXplIG9uZQpzZXR0bGVtZW50LiBBbHdheXMgYD49IDFgIGFuZCBgPD0gcmVsZWFzZXJzLmxlbigpYDsgYDFgIG1lYW5zIGFueQpzaW5nbGUgcmVsZWFzZXIgY2FuIHNldHRsZSAodGhlIHByZS1xdW9ydW0gYmVoYXZpb3VyKS4AAAAAAAl0aHJlc2hvbGQAAAAAAAAEAAAAAAAAAAV0b2tlbgAAAAAAABM=",
        "AAAAAQAAAD9EaXJlY3QgcmVjaXBpZW50IGFuZCBzaGFyZSBvZiBhIHNwbGl0IHJlbGVhc2UsIGluIGJhc2lzIHBvaW50cy4AAAAAAAAAAApQYXllZVNoYXJlAAAAAAACAAAAAAAAAAxiYXNpc19wb2ludHMAAAAEAAAAAAAAAAVwYXllZQAAAAAAABM=",
        "AAAAAQAAAYBPbmUgZW50cnkgb2YgYSBgY3JlYXRlX2VzY3Jvd3NgIGJhdGNoLiBNaXJyb3JzIHRoZSBzaW5nbGUtZXNjcm93CmNyZWF0aW9uIHBhcmFtZXRlcnMgbWludXMgdGhlIGJhdGNoLXdpZGUgYHBheWVyYC4KSW1tdXRhYmxlIGZ1bmRpbmcgY29uZmlndXJhdGlvbiBvZiBhIHBvb2xlZCBlc2Nyb3cgKGlzc3VlICMxMTMsCmRvY3MvYWRyLzAwMTEpLiBFeGlzdGVuY2Ugb2YgdGhpcyByZWNvcmQgdW5kZXIgYERhdGFLZXk6OlBvb2xlZChpZClgIGlzCndoYXQgbWFrZXMgYW4gZXNjcm93ICJwb29sZWQiOyB0aGUgYWdncmVnYXRlIGZ1bmRlZCBhbW91bnQgbGl2ZXMgaW4KYEVzY3Jvd0RhdGEuYW1vdW50YCAob25lIHNvdXJjZSBvZiB0cnV0aCBzaGFyZWQgd2l0aCBgc2V0dGxlKClgKS4AAAAAAAAAClBvb2xlZERhdGEAAAAAAAMAAAEJVW5peCBzZWNvbmRzIHVudGlsIHdoaWNoIGBjb250cmlidXRlYCBpcyBhY2NlcHRlZC4gV2hlbiBpdCBwYXNzZXMKd2l0aCB0aGUgdGFyZ2V0IHVubWV0LCB0aGUgcm91bmQgaGFzIGZhaWxlZDogY29udHJpYnV0aW9ucyBhcmUKZnJvemVuIGZvcmV2ZXIgYW5kIGV2ZXJ5IGNvbnRyaWJ1dG9yIG1heSBwdWxsIHRoZWlyIGV4YWN0IHJlY29yZGVkCmFtb3VudCBiYWNrIHdpdGggYGNsYWltX3JlZnVuZGAg4oCUIHRoZSBlc2Nyb3cgY2FuIG5ldmVyIGJlIHJlbGVhc2VkLgAAAAAAABBmdW5kaW5nX2RlYWRsaW5lAAAABgAAAIFUb3RhbCB0aGUgY29udHJpYnV0b3JzIG11c3QgcmVhY2ggZm9yIHJlbGVhc2UgdG8gYmVjb21lIHBvc3NpYmxlLgpTdHJpY3RseSBwb3NpdGl2ZSwgZml4ZWQgYXQgY3JlYXRpb24sIG5ldmVyIGNoYW5nZWQgYWZ0ZXJ3YXJkcy4AAAAAAAAOZnVuZGluZ190YXJnZXQAAAAAAAsAAADRT3B0aW9uYWwgdW5peCBzZWNvbmRzIGFmdGVyIHdoaWNoIGNvbnRyaWJ1dG9ycyBjYW4gcHVsbCB0aGVpcgpjb250cmlidXRpb25zIGJhY2sgd2l0aCBgY2xhaW1fcmVmdW5kYCBldmVuIGlmIHRoZSBwb29sIHJlYWNoZWQgaXRzCnRhcmdldCwgcHJldmVudGluZyBhIGxvc3QgcmVsZWFzZXIga2V5IGZyb20gbG9ja2luZyBmdW5kcyBmb3JldmVyIChpc3N1ZSAjMjg4KS4AAAAAAAAQcmVsZWFzZV9kZWFkbGluZQAAA+gAAAAG",
        "AAAAAQAAAAAAAAAAAAAAC1Zlc3RpbmdJbmZvAAAAAAUAAAAAAAAAEGNsYWltYWJsZV9hbW91bnQAAAALAAAAAAAAAAhzY2hlZHVsZQAAB9AAAAAPVmVzdGluZ1NjaGVkdWxlAAAAAAAAAAAMdG90YWxfYW1vdW50AAAACwAAAAAAAAANdmVzdGVkX2Ftb3VudAAAAAAAAAsAAAAAAAAAEHdpdGhkcmF3bl9hbW91bnQAAAAL",
        "AAAAAQAAAUdPbmUgcGF5ZXIncyByZWNvcmQgb24gYSBwb29sZWQgZXNjcm93IChpc3N1ZSAjMTEzLCBkb2NzL2Fkci8wMDExKS4KYGFtb3VudGAgYWNjdW11bGF0ZXMgZXZlcnkgYWNjZXB0ZWQgY29udHJpYnV0aW9uIGZyb20gdGhhdCBwYXllcjsKYHJlZnVuZGVkYCBpcyB0aGUgY2xhaW0tY29tcGxldGlvbiBtYXJrZXIgdGhhdCBtYWtlcyBhIHNlY29uZCBwYXlvdXQKaW1wb3NzaWJsZS4gUmVjb3JkcyBhcmUgb25seSBldmVyIHdyaXR0ZW4gYnkgYGNvbnRyaWJ1dGVgIGFuZApgY2xhaW1fcmVmdW5kYCwgZWFjaCB1bmRlciB0aGUgY29udHJpYnV0b3IncyBvd24gYXV0aG9yaXphdGlvbi4AAAAAAAAAAAxDb250cmlidXRpb24AAAACAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAACHJlZnVuZGVkAAAAAQ==",
        "AAAAAgAAAAAAAAAAAAAADEVzY3Jvd1N0YXR1cwAAAAQAAAAAAAAAAAAAAAZGdW5kZWQAAAAAAAAAAAAAAAAACFJlbGVhc2VkAAAAAAAAAAAAAAAIUmVmdW5kZWQAAAAAAAAAd1RoZSBwYXllciB3aXRoZHJldyB0aGUgZnVuZHMgYmVmb3JlIHRoZSBwYXllZSBhY2NlcHRlZCDigJQgc2VlCmRvY3MvYWRyLzAwMTAuIFRlcm1pbmFsLCBsaWtlIGBSZWxlYXNlZGAgYW5kIGBSZWZ1bmRlZGAuAAAAAAlDYW5jZWxsZWQAAAA=",
        "AAAAAgAAAEBXaGF0IG9uZSBgc2V0dGxlX21hbnlgIG9wZXJhdGlvbiBkb2VzIHRvIGl0cyBlc2Nyb3cgKGlzc3VlICMyOSkuAAAAAAAAAAxTZXR0bGVBY3Rpb24AAAACAAAAAAAAAC5TYW1lIHJ1bGVzIGFzIGByZWxlYXNlYDogcGF5IHRoZSBzdG9yZWQgcGF5ZWUuAAAAAAAHUmVsZWFzZQAAAAAAAAAAQ1NhbWUgcnVsZXMgYXMgYHJlZnVuZGA6IHJldHVybiB0aGUgZnVuZHMgdG8gdGhlIHN0b3JlZCBgcmVmdW5kX3RvYC4AAAAABlJlZnVuZAAA",
        "AAAABQAAAEJJZGVudGlmaWVzIHZvbHVudGFyeSByZWZ1bmRzIHN0YXJ0ZWQgYnkgdGhlIGVzY3JvdydzIHN0b3JlZCBwYXllZS4AAAAAAAAAAAANUGF5ZWVSZWZ1bmRlZAAAAAAAAAEAAAAOcGF5ZWVfcmVmdW5kZWQAAAAAAAQAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAABAAAAAAAAAAVwYXllcgAAAAAAABMAAAABAAAAAAAAAAVwYXllZQAAAAAAABMAAAABAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAAg==",
        "AAAAAQAAAG5BIHN0cmVhbSB2ZXN0cyBsaW5lYXJseSBmcm9tIGBzdGFydGAgdGhyb3VnaCBgZW5kYDsgYW4gb3B0aW9uYWwgY2xpZmYKZGVsYXlzIGF2YWlsYWJpbGl0eSB1bnRpbCBpdHMgdGltZXN0YW1wLgAAAAAAAAAAAA9WZXN0aW5nU2NoZWR1bGUAAAAAAwAAAAAAAAAFY2xpZmYAAAAAAAPoAAAABgAAAAAAAAADZW5kAAAAAAYAAAAAAAAABXN0YXJ0AAAAAAAABg==",
        "AAAAAQAAAT5BIHJlY3VycmluZyBmdW5kaW5nIHNjaGVkdWxlIChpc3N1ZSAjMTE1LCBBRFIgMDAxNSk6IHRoZSBwYXllcgpyZWNvcmRzIHRoZSB0ZXJtcyBvbmNlLCB0aGVuIGFueSBrZWVwZXIgZnVuZHMgb25lIHBlcmlvZCBhdCBhIHRpbWUKd2l0aCBgZnVuZF9uZXh0YCwgZWFjaCBwZXJpb2QgYmVjb21pbmcgYSBub3JtYWwgZXNjcm93LiBUaGUgcGF5ZXIncwpTRVAtNDEgYWxsb3dhbmNlIGNhcHMgd2hhdCBjYW4gZXZlciBiZSBwdWxsZWQ7IGNhbmNlbGxpbmcgc3RvcHMKZnV0dXJlIHBlcmlvZHMgd2l0aG91dCB0b3VjaGluZyBlc2Nyb3dzIGFscmVhZHkgY3JlYXRlZC4AAAAAAAAAAAARUmVjdXJyaW5nU2NoZWR1bGUAAAAAAAAMAAAAHkFtb3VudCBwdWxsZWQgZm9yIGVhY2ggcGVyaW9kLgAAAAAABmFtb3VudAAAAAAACwAAAEFTZXQgYnkgYGNhbmNlbF9zY2hlZHVsZWA7IGEgY2FuY2VsbGVkIHNjaGVkdWxlIG5ldmVyIGZ1bmRzIGFnYWluLgAAAAAAAAljYW5jZWxsZWQAAAAAAAABAAAAclN0b3JlZCB2ZXJiYXRpbSBvbiBldmVyeSBwZXJpb2QgZXNjcm93IChzYW1lIHJ1bGUgYXMKYEVzY3Jvd0RhdGEuY29uZGl0aW9uX3JlZmA6IG9wYXF1ZSwgcHVibGljIG9uLWNoYWluIGZvcmV2ZXIpLgAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAALUxlZGdlciB0aW1lc3RhbXAgdGhlIG5leHQgcGVyaW9kIGJlY29tZXMgZHVlLgAAAAAAAAhuZXh0X2R1ZQAAAAYAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAIVNlY29uZHMgYmV0d2VlbiBwZXJpb2QgZHVlIHRpbWVzLgAAAAAAAA5wZXJpb2Rfc2Vjb25kcwAAAAAABgAAABdQZXJpb2RzIGFscmVhZHkgZnVuZGVkLgAAAAAOcGVyaW9kc19mdW5kZWQAAAAAAAQAAAGpUmVsYXRpdmUgcmVmdW5kIHdpbmRvdywgaW4gc2Vjb25kcywgYXBwbGllZCB0byBlYWNoIHBlcmlvZCBlc2Nyb3cKd2hlbiBpdCBpcyBmdW5kZWQ6IHRoZSBwZXJpb2QgZXNjcm93J3MgYHJlZnVuZF9hZnRlcmAgaXMgdGhlCmxlZGdlciB0aW1lc3RhbXAgYXQgZnVuZGluZyBwbHVzIHRoaXMgd2luZG93LiBgTm9uZWAgbWVhbnMgbm8KcmVmdW5kIGRlYWRsaW5lLiBSZWxhdGl2ZSBvbiBwdXJwb3NlOiBhbiBhYnNvbHV0ZSBkZWFkbGluZSBzdG9yZWQKYXQgY3JlYXRpb24gd291bGQgcGFzcyB3aGlsZSBwZXJpb2RzIHJlbWFpbiwgYW5kIGV2ZXJ5IGxhdGVyCmBmdW5kX25leHRgIHdvdWxkIGZhaWwgdGhlIGNyZWF0aW9uIHBhdGgncyBgcmVmdW5kX2FmdGVyIDw9IG5vd2AKY2hlY2ssIHNvIHRoZSBzY2hlZHVsZSBjb3VsZCBuZXZlciBjb21wbGV0ZS4AAAAAAAAUcmVmdW5kX2FmdGVyX3NlY29uZHMAAAPoAAAABgAAACdTaW5nbGUgcmVsZWFzZXIgb2YgZXZlcnkgcGVyaW9kIGVzY3Jvdy4AAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAALUhvdyBtYW55IHBlcmlvZHMgdGhlIHNjaGVkdWxlIGZ1bmRzIGluIHRvdGFsLgAAAAAAAA10b3RhbF9wZXJpb2RzAAAAAAAABA==",
        "AAAAAAAAAD1SZWNvcmRzIHRoZSBwYXllZSdzIGFjY2VwdGFuY2UgZm9yIGFuIG9wdGVkLWluIGZ1bmRlZCBlc2Nyb3cuAAAAAAAABmFjY2VwdAAAAAAAAgAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAAAAAAAANY3JlYXRlX2VzY3JvdwAAAAAAAAsAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAAAAAA1mZWVfcmVjaXBpZW50AAAAAAAD6AAAABMAAAAAAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAaNCYXRjaCB2ZXJzaW9uIG9mIGBjcmVhdGVfZXNjcm93YC4gQ3JlYXRlcyBvbmUgZXNjcm93IHBlciBpdGVtLCBpbgppbnB1dCBvcmRlciwgYW5kIHJldHVybnMgdGhlIG5ldyBpZHMgaW4gdGhlIHNhbWUgb3JkZXIgYXMgYGl0ZW1zYC4KYHBheWVyYCBhdXRob3JpemVzIG9uY2UgZm9yIHRoZSB3aG9sZSBjYWxsLiBGYWlscyBhdG9taWNhbGx5OiBpZgphbnkgaXRlbSBpcyBpbnZhbGlkIChiYWQgYW1vdW50LCBwYXN0IGByZWZ1bmRfYWZ0ZXJgLCBvdmVyc2l6ZWQKYGNvbmRpdGlvbl9yZWZgLCBzaG9ydC1kZWxpdmVyaW5nIHRva2VuKSB0aGUgd2hvbGUgY2FsbCByZXZlcnRzIGFuZApubyBlc2Nyb3dzIGFyZSBjcmVhdGVkLgoKYGl0ZW1zLmxlbigpYCBtdXN0IGJlIGA8PSBNQVhfQkFUQ0hfU0laRWAg4oCUIHNlZSBkb2NzL2Fkci8wMDEyLgAAAAAOY3JlYXRlX2VzY3Jvd3MAAAAAAAIAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFaXRlbXMAAAAAAAPqAAAH0AAAAApDcmVhdGVJdGVtAAAAAAABAAAD6QAAA+oAAAAGAAAAAw==",
        "AAAAAAAABABMb2NrcyBgYW1vdW50YCBvZiBgdG9rZW5gIHB1bGxlZCBmcm9tIGBwYXllcmAgYW5kIGhvbGRzIGl0IGZvciBgcGF5ZWVgLgpgY29uZGl0aW9uX3JlZmAgaXMgYm91bmRlZCAoZG9jcy90aHJlYXQtbW9kZWwubWQgVDEwIGFuZCBST0FETUFQLm1kClBoYXNlIEU1KS4gYHJlbGVhc2VyYCBpcyB0aGUKYWRkcmVzcyBwZXJtaXR0ZWQgdG8gY2FsbCBgcmVsZWFzZWAvYHJlZnVuZGAgb24gdGhpcyBlc2Nyb3cKKGRvY3MvYWRyLzAwMDIpLiBgcmVmdW5kX2FmdGVyYCBpcyBvcHRpb25hbCAoZG9jcy9hZHIvMDAwNCkuCmBub3RpZnlfcGF5ZWVgIG9wdHMgYW4gaW1wbGVtZW50aW5nIGNvbnRyYWN0IHBheWVlIGludG8KYG9uX2VzY3Jvd19yZWxlYXNlZChlc2Nyb3dfaWQsIGFtb3VudClgIChkb2NzL2Fkci8wMDA1LXJlbGVhc2UtY2FsbGJhY2spLgpUaGUgcGF5ZXIKbXVzdCBhdXRob3JpemUgY3JlYXRpb24sIGFuZCB0aGUgcGF5ZWUgbXVzdCBhbHNvIGF1dGhvcml6ZSBpZgpgbm90aWZ5X3BheWVlYCBpcyB0cnVlLiBgcmVmdW5kX3RvYCBpcyB0aGUgb3B0aW9uYWwgcmVmdW5kCmRlc3RpbmF0aW9uIGZvciBhIHNwb25zb3JlZCBlc2Nyb3cgd2hlcmUgdGhlIGZ1bmRlciAoYHBheWVyYCkgaXMKbm90IHdobyBzaG91bGQgZ2V0IHRoZSBtb25leSBiYWNrIChkb2NzL2Fkci8wMDA5KTogYE5vbmVgIG1lYW5zCmBwYXllcmA7IGl0IG1heSBub3QgYmUgdGhpcyBjb250cmFjdCdzIG93biBhZGRyZXNzLCBhbmQgdGhlCmBwYXllcmAncyBhdXRoIG9uIHRoaXMgY2FsbCBjb3ZlcnMgaXQuIGBjb25kaXRpb25fcmVmYCBpcyBzdG9yZWQKdmVyYmF0aW0gYW5kIGlzIHB1YmxpYyBvbi1jaGFpbiBmb3JldmVyIChkb2NzL3RocmVhdC1tb2RlbC5tZCBUOSk6CnBhc3MgYW4gb3BhcXVlIGlkLCBuZXZlciBwcml2YXRlIG9yIHBlcnNvbmFsIGRhdGEuIEZvciBNLW9mLU4KcmVsZWFzZXJzIHVzZSBgY3JlYXRlX2VzY3Jvd193aXRoX3JlbGVhc2Vyc2AuCgpUaGlzIGlzIGEgZGVwb3NpdCBwYXRoLCBzbyBpdCBpcyBnYXRlZCBieSB0AAAAE2NyZWF0ZV9zcGxpdF9lc2Nyb3cAAAAACwAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAZwYXllZXMAAAAAA+oAAAfQAAAAClBheWVlU2hhcmUAAAAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAADHJlZnVuZF9hZnRlcgAAA+gAAAAGAAAAAAAAAAxub3RpZnlfcGF5ZWUAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAAAAAANZmVlX3JlY2lwaWVudAAAAAAAA+gAAAATAAAAAAAAAAdmZWVfYnBzAAAAA+gAAAAEAAAAAQAAA+kAAAAGAAAAAw==",
        "AAAAAAAAADxDcmVhdGVzIGEgZml4ZWQtdG90YWwgZXNjcm93IHdpdGggYSBsaW5lYXIgdmVzdGluZyBzY2hlZHVsZS4AAAAWY3JlYXRlX3N0cmVhbWVkX2VzY3JvdwAAAAAACAAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAIc2NoZWR1bGUAAAfQAAAAD1Zlc3RpbmdTY2hlZHVsZQAAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAANVDcmVhdGVzIGEgc2luZ2xlLXJlbGVhc2VyIGVzY3JvdyB3aXRoIGFuIG9wdGlvbmFsIGVhcmxpZXN0IHJlbGVhc2UgdGltZS4KUmVsZWFzZSBpcyBhbGxvd2VkIGF0IHRoZSBjb25maWd1cmVkIHRpbWVzdGFtcC4gQWNjZXB0cyB0aGUgc2FtZQpvcHRpb25hbCBgZmVlX3JlY2lwaWVudGAvYGZlZV9icHNgIHBhaXIgYXMgYGNyZWF0ZV9lc2Nyb3dgCihkb2NzL2Fkci8wMDEwKS4AAAAAAAAaY3JlYXRlX2VzY3Jvd19yZWxlYXNlX3RpbWUAAAAAAAwAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAAAAAAACHJlbGVhc2VyAAAAEwAAAAAAAAAMcmVmdW5kX2FmdGVyAAAD6AAAAAYAAAAAAAAADG5vdGlmeV9wYXllZQAAAAEAAAAAAAAACXJlZnVuZF90bwAAAAAAA+gAAAATAAAAAAAAABJyZWxlYXNlX25vdF9iZWZvcmUAAAAAA+gAAAAGAAAAAAAAAA1mZWVfcmVjaXBpZW50AAAAAAAD6AAAABMAAAAAAAAAB2ZlZV9icHMAAAAD6AAAAAQAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAZNTYW1lIGFzIGBjcmVhdGVfZXNjcm93YCwgYnV0IHRoZSBlc2Nyb3cgaXMgc2V0dGxlZCBieSBNLW9mLU4KcmVsZWFzZXJzIGluc3RlYWQgb2Ygb25lIGFkZHJlc3MgKGRvY3MvYWRyLzAwMDcpOiBgdGhyZXNob2xkYApkaXN0aW5jdCBhZGRyZXNzZXMgZnJvbSBgcmVsZWFzZXJzYCBtdXN0IGF1dGhvcml6ZSBhIHNldHRsZW1lbnQuClRoZSBzZXQgaXMgc3RvcmVkIGF0IGNyZWF0aW9uIGFuZCBjYW5ub3QgYmUgY2hhbmdlZCBhZnRlcndhcmRzIOKAlAp0aGVyZSBpcyBubyBhZG1pbiBhbmQgbm8gc2V0dGVyLiBSZWplY3RzIGFuIGVtcHR5IHNldCwgbW9yZSB0aGFuCjEwIHJlbGVhc2VycywgZHVwbGljYXRlIGFkZHJlc3NlcywgYW5kIGEgdGhyZXNob2xkIG9mIDAgb3Igb25lCmxhcmdlciB0aGFuIHRoZSBzZXQuAAAAABxjcmVhdGVfZXNjcm93X3dpdGhfcmVsZWFzZXJzAAAACgAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAJcmVsZWFzZXJzAAAAAAAD6gAAABMAAAAAAAAACXRocmVzaG9sZAAAAAAAAAQAAAAAAAAADHJlZnVuZF9hZnRlcgAAA+gAAAAGAAAAAAAAAAxub3RpZnlfcGF5ZWUAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAEAAAPpAAAABgAAAAM=",
        "AAAAAAAAAIZDcmVhdGVzIGFuIGVzY3JvdyB3aXRoIGFuIG9wdC1pbiBwYXllZSBhY2NlcHRhbmNlIGdhdGUuIEV4aXN0aW5nCmludGVncmF0aW9ucyBjYW4ga2VlcCB1c2luZyBgY3JlYXRlX2VzY3Jvd2AsIHdoaWNoIGRlZmF1bHRzIHRoaXMgb2ZmLgAAAAAAHWNyZWF0ZV9lc2Nyb3dfd2l0aF9hY2NlcHRhbmNlAAAAAAAACQAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAATcmVxdWlyZXNfYWNjZXB0YW5jZQAAAAABAAAAAAAAAAlyZWZ1bmRfdG8AAAAAAAPoAAAAEwAAAAEAAAPpAAAABgAAAAM=",
        "AAAAAAAAAQtDcmVhdGVzIGFuIGVzY3JvdyB3aXRoIG9wdGlvbmFsIG9uLWNoYWluIGlkZW1wb3RlbmN5IGZvciB0aGUKYChwYXllciwgY29uZGl0aW9uX3JlZilgIHBhaXIuIFdoZW4gYHVuaXF1ZV9yZWZgIGlzIHRydWUsIGEgZHVwbGljYXRlCnJldHVybnMgYER1cGxpY2F0ZUNvbmRpdGlvblJlZmA7IGNhbGwgYGdldF91bmlxdWVfZXNjcm93YCB0byByZWNvdmVyCnRoZSBvcmlnaW5hbCBpZC4gRXhpc3RpbmcgYGNyZWF0ZV9lc2Nyb3dgIGNhbGxlcnMgcmVtYWluIHVuY2hhbmdlZC4AAAAAHWNyZWF0ZV9lc2Nyb3dfd2l0aF91bmlxdWVuZXNzAAAAAAAADAAAAAAAAAAFcGF5ZXIAAAAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAGYW1vdW50AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAAAxyZWZ1bmRfYWZ0ZXIAAAPoAAAABgAAAAAAAAAMbm90aWZ5X3BheWVlAAAAAQAAAAAAAAAJcmVmdW5kX3RvAAAAAAAD6AAAABMAAAAAAAAADWZlZV9yZWNpcGllbnQAAAAAAAPoAAAAEwAAAAAAAAAHZmVlX2JwcwAAAAPoAAAABAAAAAAAAAAKdW5pcXVlX3JlZgAAAAAAAQAAAAEAAAPpAAAABgAAAAM=",
        "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAAPQAAAAAAAAAITm90Rm91bmQAAAABAAAAAAAAAA1JbnZhbGlkQW1vdW50AAAAAAAAAgAAAAAAAAAMVW5hdXRob3JpemVkAAAAAwAAAAAAAAAJTm90RnVuZGVkAAAAAAAABAAAALpgcmVmdW5kX2FmdGVyYCB3YXMgbm90IHN0cmljdGx5IGluIHRoZSBmdXR1cmUgYXQgY3JlYXRpb24g4oCUIHNlZQpkb2NzL2Fkci8wMDA0OiBhIGRlYWRsaW5lIHRoYXQgaGFzIGFscmVhZHkgcGFzc2VkIHdvdWxkIGxldAphbnlvbmUgcmVmdW5kIHRoZSBlc2Nyb3cgYmVmb3JlIHRoZSByZWxlYXNlciBjb3VsZCBldmVyIGFjdC4AAAAAABJJbnZhbGlkUmVmdW5kQWZ0ZXIAAAAAAAUAAACjVGhlIGNvbnRyYWN0J3MgdG9rZW4gYmFsYW5jZSBkaWRuJ3QgcmlzZSBieSBleGFjdGx5IGBhbW91bnRgCmFjcm9zcyBgY3JlYXRlX2VzY3Jvd2AncyB0cmFuc2ZlciAoYSBseWluZyBvciBzaG9ydC1kZWxpdmVyaW5nCnRva2VuKSDigJQgc2VlIGRvY3MvdGhyZWF0LW1vZGVsLm1kIFQ1LgAAAAAPQmFsYW5jZU1pc21hdGNoAAAAAAYAAAEAYGNvbmRpdGlvbl9yZWZgIGV4Y2VlZGVkIHRoZSBtYXhpbXVtIGFsbG93ZWQgbGVuZ3RoIChjdXJyZW50bHkKNjQgYnl0ZXMpIOKAlCBzZWUgZG9jcy90aHJlYXQtbW9kZWwubWQgVDEwIGFuZCBST0FETUFQLm1kIFBoYXNlIEU1LgpCb3VuZGVkIHRvIGtlZXAgc3RvcmFnZSBhbmQgZXZlbnQgY29zdHMgcHJlZGljdGFibGU7IHJlamVjdCBhdApjcmVhdGlvbiBzbyBubyBvbi1jaGFpbiBzdG9yYWdlIGlzIHdhc3RlZCBvbiBhbiBvdmVyc2l6ZWQgcmVmLgAAABNDb25kaXRpb25SZWZUb29Mb25nAAAAAAcAAAA2YHRva2VuYCBpcyBub3QgaW4gdGhlIGltbXV0YWJsZSBkZXBsb3ktdGltZSBhbGxvd2xpc3QuAAAAAAAPRGlzYWxsb3dlZFRva2VuAAAAAAgAAACDVGhlIG9wdGVkLWluIHBheWVlIGNhbGxiYWNrIHJldHVybmVkIGFuIGVycm9yIG9yIGNvdWxkIG5vdCBiZQppbnZva2VkLiBUaGUgcmVsZWFzZSB0cmFuc2FjdGlvbiAoaW5jbHVkaW5nIGl0cyB0cmFuc2Zlcikgcm9sbHMgYmFjay4AAAAADkNhbGxiYWNrRmFpbGVkAAAAAAAJAAAA/WBuZXdfcGF5ZWVgIGlzIGludmFsaWQ6IGl0IGlzIGVpdGhlciB0aGUgY29udHJhY3QncyBvd24gYWRkcmVzcwpvciB0aGUgcGF5ZXIncyBhZGRyZXNzLiBUaGUgY29udHJhY3QgYWRkcmVzcyBjYW4gbmV2ZXIgc2lnbiB0bwphY2NlcHQgYSBwYXlvdXQ7IHRoZSBwYXllciBpcyBleGNsdWRlZCBzbyBhIHBheWVyIGNhbm5vdCByZWRpcmVjdAp0aGUgcmVsZWFzZSBkZXN0aW5hdGlvbiB0byB0aGVtc2VsdmVzIHZpYSBhIGNvbGx1ZGluZyBwYXllZS4AAAAAAAAPSW52YWxpZE5ld1BheWVlAAAAACUAAAAAAAAACE92ZXJmbG93AAAADAAAAGxUaGUgcmVsZWFzZXIgc2V0IGlzIGVtcHR5LCBvciBgdGhyZXNob2xkYCBpcyAwIG9yIGxhcmdlciB0aGFuIHRoZQpudW1iZXIgb2YgcmVsZWFzZXJzIOKAlCBzZWUgZG9jcy9hZHIvMDAwNy4AAAAQSW52YWxpZFRocmVzaG9sZAAAAA0AAABDTW9yZSB0aGFuIGBNQVhfUkVMRUFTRVJTYCAoMTApIGFkZHJlc3NlcyB3ZXJlIHN1cHBsaWVkIGF0IGNyZWF0aW9uLgAAAAAQVG9vTWFueVJlbGVhc2VycwAAAA4AAACfRmV3ZXIgZGlzdGluY3QgYXBwcm92YWxzIHdlcmUgc3VwcGxpZWQgdGhhbiB0aGUgZXNjcm93J3MgdGhyZXNob2xkLApvciBhIHNpbmdsZSByZWxlYXNlciB0cmllZCB0byBzZXR0bGUgYSBxdW9ydW0gZXNjcm93IHRocm91Z2ggdGhlCnNpbmdsZS1jYWxsZXIgZW50cnkgcG9pbnQuAAAAAA9UaHJlc2hvbGROb3RNZXQAAAAADwAAAGhUaGUgc2FtZSBhZGRyZXNzIGFwcGVhcmVkIHR3aWNlIGluIG9uZSBhcHByb3ZhbCBsaXN0LiBEdXBsaWNhdGVzCm5ldmVyIGNvdW50IHR3aWNlIHRvd2FyZCB0aGUgdGhyZXNob2xkLgAAABFEdXBsaWNhdGVBcHByb3ZlcgAAAAAAABAAAABAVGhlIHNhbWUgYWRkcmVzcyBhcHBlYXJlZCB0d2ljZSBpbiB0aGUgcmVsZWFzZXIgc2V0IGF0IGNyZWF0aW9uLgAAABFEdXBsaWNhdGVSZWxlYXNlcgAAAAAAABEAAAAAAAAAEkFjY2VwdGFuY2VSZXF1aXJlZAAAAAAAEgAAAAAAAAAXQWNjZXB0YW5jZU5vdENvbmZpZ3VyZWQAAAAAEwAAAAAAAAAPQWxyZWFkeUFjY2VwdGVkAAAAABQAAAA4VGhlIG5ldyByZWxlYXNlciBjYW5ub3QgYmUgdGhlIGVzY3JvdyBjb250cmFjdCBvciBwYXllZS4AAAAPSW52YWxpZFJlbGVhc2VyAAAAABgAAAB8YHJlZnVuZF90b2Agd2FzIHRoZSBlc2Nyb3cgY29udHJhY3QncyBvd24gYWRkcmVzcyDigJQgZnVuZHMgc2VudAp0aGVyZSBvbiByZWZ1bmQgY291bGQgbmV2ZXIgYmUgbW92ZWQgYWdhaW4gKGRvY3MvYWRyLzAwMDkpLgAAAA9JbnZhbGlkUmVmdW5kVG8AAAAAFQAAAERUaGUgY29uZmlndXJlZCByZWxlYXNlIHRpbWUgaXMgaW4gdGhlIHBhc3Qgb3IgYWZ0ZXIgdGhlIHJlZnVuZCB0aW1lLgAAABdJbnZhbGlkUmVsZWFzZU5vdEJlZm9yZQAAAAAWAAAAMVJlbGVhc2Ugd2FzIGF0dGVtcHRlZCBiZWZvcmUgdGhlIGNvbmZpZ3VyZWQgdGltZS4AAAAAAAAPUmVsZWFzZVRvb0Vhcmx5AAAAABcAAACtQSBiYXRjaCBjYWxsIHdhcyBwYXNzZWQgbW9yZSB0aGFuIGBNQVhfQkFUQ0hfU0laRWAgaXRlbXMg4oCUIHNlZQpkb2NzL2Fkci8wMDEyLiBDYWxsZXJzIG11c3QgY2h1bmsuIEFwcGVuZGVkIGF0IHRoZSBlbmQgc28gZXhpc3RpbmcKZGlzY3JpbWluYW50cyBrZWVwIHRoZWlyIG9uLWNoYWluIHZhbHVlcy4AAAAAAAANQmF0Y2hUb29MYXJnZQAAAAAAABkAAACIYGNvbnRyaWJ1dGVgL2BjbGFpbV9yZWZ1bmRgL2BnZXRfY29udHJpYnV0aW9uYCBvbiBhIG5vbi1wb29sZWQKZXNjcm93LCBvciBgZ2V0X3Bvb2xlZGAgb24gYSBub24tcG9vbGVkL3Vua25vd24gaWQg4oCUIHNlZQpkb2NzL2Fkci8wMDExLgAAAAlOb3RQb29sZWQAAAAAAAAaAAAAv0EgY29udHJpYnV0aW9uIGFycml2ZWQgYWZ0ZXIgdGhlIHBvb2xlZCBlc2Nyb3cncyBmdW5kaW5nIGRlYWRsaW5lLgpMYXRlIGNvbnRyaWJ1dGlvbnMgY2FuIG5ldmVyIGJlIGFjY2VwdGVkOiB0aGUgcm91bmQncyBvdXRjb21lCihyZWxlYXNlIHZzIHBlci1jb250cmlidXRvciByZWZ1bmRzKSBpcyBmaXhlZCBhdCB0aGUgZGVhZGxpbmUuAAAAABVGdW5kaW5nRGVhZGxpbmVQYXNzZWQAAAAAAAAbAAAAv0EgY29udHJpYnV0aW9uIHdvdWxkIHB1c2ggdGhlIHBvb2xlZCB0b3RhbCBwYXN0IHRoZSBmdW5kaW5nIHRhcmdldAoob3ZlcmZ1bmRpbmcgaXMgcmVqZWN0ZWQsIG5vdCBhY2NlcHRlZCksIHRoZSB0YXJnZXQgaXMgYWxyZWFkeSBtZXQsCm9yIGEgcmVmdW5kIHdhcyBjbGFpbWVkIG9uIGEgZnVsbHkgZnVuZGVkIHBvb2xlZCBlc2Nyb3cuAAAAABRGdW5kaW5nVGFyZ2V0UmVhY2hlZAAAABwAAAB0YHJlbGVhc2VgIG9uIGEgcG9vbGVkIGVzY3JvdyB3aG9zZSBmdW5kZWQgdG90YWwgaXMgYmVsb3cgdGhlCmZ1bmRpbmcgdGFyZ2V0IOKAlCBwYXJ0aWFsIGZ1bmRpbmcgaXMgbmV2ZXIgcmVsZWFzYWJsZS4AAAARRnVuZGluZ0luY29tcGxldGUAAAAAAAAdAAAAhmBjbGFpbV9yZWZ1bmRgIGJlZm9yZSB0aGUgZnVuZGluZyBkZWFkbGluZSBwYXNzZWQgb24gYSByb3VuZCB0aGF0CmlzIHN0aWxsIChvciBub3cgZnVsbHkpIGZ1bmRlZC4gQ2xhaW1zIG9wZW4gb25seSBmb3IgYSBmYWlsZWQgcm91bmQuAAAAAAANUmVmdW5kTm90T3BlbgAAAAAAAB4AAAAzVGhlIHNhbWUgY29udHJpYnV0b3IgdHJpZWQgdG8gY2xhaW0gYSByZWZ1bmQgdHdpY2UuAAAAAA9BbHJlYWR5UmVmdW5kZWQAAAAAHwAAADtgY2xhaW1fcmVmdW5kYCBieSBhbiBhZGRyZXNzIHdpdGggbm8gcmVjb3JkZWQgY29udHJpYnV0aW9uLgAAAAAOTm9Db250cmlidXRpb24AAAAAACAAAADzYHJlZnVuZGAvYHJlZnVuZF93aXRoX2FwcHJvdmFsc2AvYGNhbmNlbGAvYHRvcF91cGAgb24gYSBwb29sZWQKZXNjcm93OiBwdXNoaW5nIHRoZSB3aG9sZSBwb29sZWQgdG90YWwgdG8gb25lIGFkZHJlc3Mgd291bGQgdmlvbGF0ZQpwZXItY29udHJpYnV0b3IgYWNjb3VudGluZy4gUG9vbGVkIHJlZnVuZHMgYXJlIHB1bGwtYmFzZWQKKGBjbGFpbV9yZWZ1bmRgKTsgcG9vbGVkIGZ1bmRpbmcgaXMgYGNvbnRyaWJ1dGVgLW9ubHkuAAAAABVOb3RTdXBwb3J0ZWRGb3JQb29sZWQAAAAAAAAhAAAAQFRoZSBmdW5kaW5nIGRlYWRsaW5lIHdhcyBub3Qgc3RyaWN0bHkgaW4gdGhlIGZ1dHVyZSBhdCBjcmVhdGlvbi4AAAAWSW52YWxpZEZ1bmRpbmdEZWFkbGluZQAAAAAAIgAAADhBIHNwbGl0IHNldHRsZW1lbnQgYW1vdW50IGlzIG91dHNpZGUgdGhlIGVzY3Jvd2VkIHJhbmdlLgAAABdJbnZhbGlkU2V0dGxlbWVudEFtb3VudAAAAAA0AAAAf2BzZXR0bGVgIG9uIGEgc3RyZWFtZWQgKHZlc3RpbmcpIG9yIG11bHRpLXBheWVlIHNwbGl0IGVzY3JvdzogdGhvc2UKaGF2ZSB0aGVpciBvd24gc2V0dGxlbWVudCBydWxlcywgc28gdXNlIGByZWxlYXNlYC9gcmVmdW5kYC4AAAAAFlNldHRsZW1lbnROb3RTdXBwb3J0ZWQAAAAAADUAAADSVGhlIG9wdGlvbmFsIHByb3RvY29sIGZlZSB3YXMgbWlzY29uZmlndXJlZCBhdCBjcmVhdGlvbjogYGJwc2AKYWJvdmUgW2BNQVhfRkVFX0JQU2BdICgxMCAlKSwgYSByZWNpcGllbnQgZXF1YWwgdG8gdGhlIGVzY3Jvdwpjb250cmFjdCBpdHNlbGYsIG9yIGFuIGFtb3VudCB0aGF0IHdvdWxkIG92ZXJmbG93IHRoZSBmZWUgbWF0aCDigJQKc2VlIGRvY3MvYWRyLzAwMTAuAAAAAAAKSW52YWxpZEZlZQAAAAAAIwAAAAAAAAAQSW52YWxpZFBheWVlTGlzdAAAACkAAAAAAAAADVRvb01hbnlQYXllZXMAAAAAAAAqAAAAAAAAAA5EdXBsaWNhdGVQYXllZQAAAAAAKwAAAAAAAAASSW52YWxpZEJhc2lzUG9pbnRzAAAAAAAsAAAAAAAAABNTcGxpdEFtb3VudE92ZXJmbG93AAAAAC0AAABCVGhlIGNvbnRyYWN0J3MgdG9rZW4gYmFsYW5jZSBpcyBiZWxvdyB0aGUgcmVxdWVzdGVkIHN0cmVhbSBwYXlvdXQuAAAAAAAQUG9vbEluc3VmZmljaWVudAAAAC8AAAA5YHdpdGhkcmF3YC9gZ2V0X3Zlc3RpbmdgIG9uIGFuIGVzY3JvdyB3aXRob3V0IGEgc2NoZWR1bGUuAAAAAAAAC05vdFN0cmVhbWVkAAAAADAAAAA9SW52YWxpZCBzdGFydC9lbmQgb3JkZXIgb3IgY2xpZmYgb3V0c2lkZSB0aGUgc2NoZWR1bGUgYm91bmRzLgAAAAAAABZJbnZhbGlkVmVzdGluZ1NjaGVkdWxlAAAAAAAxAAAAJU5vIHZlc3RlZCBhbW91bnQgaXMgbGVmdCB0byB3aXRoZHJhdy4AAAAAAAARTm90aGluZ1RvV2l0aGRyYXcAAAAAAAAyAAAAMVN0cmVhbXMgaGF2ZSBhIGZpeGVkIHRvdGFsOyBgdG9wX3VwYCBpcyByZWplY3RlZC4AAAAAAAAWU3RyZWFtVG9wVXBVbnN1cHBvcnRlZAAAAAAAMwAAAINUaGUgcmVmdW5kIGRlYWRsaW5lIGlzIGFic2VudCwgYWxyZWFkeSBlbGFwc2VkLCBvciB0aGUgcmVwbGFjZW1lbnQKZGVhZGxpbmUgaXMgbm90IHN0cmljdGx5IGxhdGVyIHRoYW4gdGhlIGN1cnJlbnQgb25lIChpc3N1ZSAjNDEpLgAAAAAWSW52YWxpZFJlZnVuZEV4dGVuc2lvbgAAAAAALgAAAGtBbiBvdXRib3VuZCByZWxlYXNlIHRyYW5zZmVyIGZhaWxlZDsgdGhlIGZ1bmRlZCBlc2Nyb3cgcmVtYWlucwpyZXRyeWFibGUgYW5kIG1heSBzdGlsbCB1c2UgaXRzIHJlZnVuZCBwYXRoLgAAAAANVW5kZWxpdmVyYWJsZQAAAAAAACQAAABQQSBkZXBvc2l0IHBhdGggd2FzIGNhbGxlZCB3aGlsZSB0aGUgZW1lcmdlbmN5IHBhdXNlIGlzIG9uIOKAlCBzZWUKZG9jcy9hZHIvMDAxMS4AAAAGUGF1c2VkAAAAAAAmAAAAXWBwYXVzZWAgb24gYW4gYWxyZWFkeS1wYXVzZWQgY29udHJhY3QuIFRoZSB0cmFuc2l0aW9uIGRpZCBub3QKaGFwcGVuLCBzbyBubyBldmVudCBpcyBlbWl0dGVkLgAAAAAAAA1BbHJlYWR5UGF1c2VkAAAAAAAAJwAAAFdgdW5wYXVzZWAgb24gYSBydW5uaW5nIGNvbnRyYWN0LiBUaGUgdHJhbnNpdGlvbiBkaWQgbm90IGhhcHBlbiwgc28Kbm8gZXZlbnQgaXMgZW1pdHRlZC4AAAAACU5vdFBhdXNlZAAAAAAAACgAAABnYHJlbGVhc2Vfd2l0aF9hdHRlc3RhdGlvbmAgd2FzIGNhbGxlZCBvbiBhbiBlc2Nyb3cgd2l0aCBubwpgYXR0ZXN0ZXJgIGNvbmZpZ3VyZWQgKFBoYXNlIEU1LCBpc3N1ZSAjNDIpLgAAAAAVQXR0ZXN0ZXJOb3RDb25maWd1cmVkAAAAAAAANgAAADdgZnVuZF9uZXh0YCBiZWZvcmUgdGhlIG5leHQgcGVyaW9kIGlzIGR1ZSAoaXNzdWUgIzExNSkuAAAAABBTY2hlZHVsZVRvb0Vhcmx5AAAANwAAADdgZnVuZF9uZXh0YCBhZnRlciBldmVyeSBwZXJpb2Qgd2FzIGZ1bmRlZCAoaXNzdWUgIzExNSkuAAAAABBTY2hlZHVsZUNvbXBsZXRlAAAAOAAAAE9gZnVuZF9uZXh0YCBvciBhIHNlY29uZCBgY2FuY2VsX3NjaGVkdWxlYCBvbiBhIGNhbmNlbGxlZCBzY2hlZHVsZQooaXNzdWUgIzExNSkuAAAAABFTY2hlZHVsZUNhbmNlbGxlZAAAAAAAADkAAAB6VGhlIHBheWVyJ3MgYWxsb3dhbmNlIGZvciB0aGlzIGNvbnRyYWN0IGlzIGJlbG93IG9uZSBwZXJpb2QncwphbW91bnQg4oCUIG9yIGhhcyBleHBpcmVkLCB3aGljaCByZWFkcyBhcyB6ZXJvIChpc3N1ZSAjMTE1KS4AAAAAABJBbGxvd2FuY2VFeGhhdXN0ZWQAAAAAADoAAABBQSBzY2hlZHVsZSB3aXRoIGEgemVybyBwZXJpb2Qgb3IgemVybyB0b3RhbCBwZXJpb2RzIChpc3N1ZSAjMTE1KS4AAAAAAAAPSW52YWxpZFNjaGVkdWxlAAAAADsAAAB2QSB1bmlxdWVuZXNzLWVuYWJsZWQgY3JlYXRpb24gdXNlZCBhbiBhbHJlYWR5LWluZGV4ZWQgcGFpci4gVXNlCmBnZXRfdW5pcXVlX2VzY3Jvd2AgdG8gcmVjb3ZlciB0aGUgb3JpZ2luYWwgZXNjcm93IGlkLgAAAAAAFUR1cGxpY2F0ZUNvbmRpdGlvblJlZgAAAAAAADwAAABaVGhlIHJlbGVhc2UgZGVhZGxpbmUgd2FzIG5vdCBzdHJpY3RseSBhZnRlciB0aGUgZnVuZGluZyBkZWFkbGluZSBhdCBjcmVhdGlvbiAoaXNzdWUgIzI4OCkuAAAAAAAWSW52YWxpZFJlbGVhc2VEZWFkbGluZQAAAAAAPQAAAJxUaGUgZXNjcm93IHNoYXBlIGlzIG5vdCBzdXBwb3J0ZWQgYnkgdGhlIGZpcnN0IG1pZ3JhdGlvbiBwcm90b2NvbAoocG9vbGVkIGFuZCB2ZXN0aW5nIGVzY3Jvd3MgaGF2ZSBhdXhpbGlhcnkgcmVjb3JkcyB0aGF0IG5lZWQgdGhlaXIgb3duCm1pZ3JhdGlvbiBwYXlsb2FkKS4AAAATTWlncmF0aW9uTm90QWxsb3dlZAAAAC20AAAAe1RoZSByZWNlaXZpbmcgZGVwbG95bWVudCBpcyBub3QgY29uZmlndXJlZCB0byB0cnVzdCB0aGUgc291cmNlCmRlcGxveW1lbnQsIG9yIHRoZSBzb3VyY2UgZGlkIG5vdCBhdXRob3JpemUgdGhlIGltcG9ydCBjYWxsLgAAAAAWTWlncmF0aW9uSW52YWxpZFNvdXJjZQAAAAAttQ==",
        "AAAABQAAAAAAAAAAAAAAFlJlZnVuZERlYWRsaW5lRXh0ZW5kZWQAAAAAAAEAAAAYcmVmdW5kX2RlYWRsaW5lX2V4dGVuZGVkAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAAAAAAADG9sZF9kZWFkbGluZQAAAAYAAAAAAAAAAAAAAAxuZXdfZGVhZGxpbmUAAAAGAAAAAAAAAAI=",
        "AAAAAAAAArVSZWFkLW9ubHkgc29sdmVuY3kgY2hlY2sgZm9yIG9uZSB0b2tlbiAoaXNzdWUgIzM5KTogcmV0dXJucwpgKGJhbGFuY2UsIGxpYWJpbGl0aWVzKWAsIHdoZXJlIGBiYWxhbmNlYCBpcyB0aGlzIGNvbnRyYWN0J3MgY3VycmVudApiYWxhbmNlIG9mIGB0b2tlbmAgYW5kIGBsaWFiaWxpdGllc2AgaXMgdGhlIHN1bSBvZiBgYW1vdW50YCBvdmVyCmV2ZXJ5IGVzY3JvdyBpbiBgdG9rZW5gIHRoYXQgaXMgc3RpbGwgYEZ1bmRlZGAgKHBvb2xlZCBlc2Nyb3dzIGNvdW50CnRoZWlyIGZ1bmRlZCB0b3RhbCBuZXQgb2YgY2xhaW1lZCByZWZ1bmRzKS4gVGhlIGNvbnRyYWN0IGlzIHNvbHZlbnQKZm9yIGB0b2tlbmAgZXhhY3RseSB3aGVuIGBiYWxhbmNlID49IGxpYWJpbGl0aWVzYC4KCmBsaWFiaWxpdGllc2AgaXMgbWFpbnRhaW5lZCBvbi1jaGFpbiBieSBldmVyeSBzdGF0ZSBjaGFuZ2UgdGhhdAptb3ZlcyB2YWx1ZSDigJQgY3JlYXRpb24sIGB0b3BfdXBgIGFuZCBgY29udHJpYnV0ZWAgYWRkLCBhbmQKcmVsZWFzZS9yZWZ1bmQvY2FuY2VsL2BjbGFpbV9yZWZ1bmRgIHN1YnRyYWN0IOKAlCBpbiB0aGUgc2FtZQppbnZvY2F0aW9uLCBzbyBpdCBjYW4gbmV2ZXIgZHJpZnQgZnJvbSB0aGUgZXNjcm93cyB0aGVtc2VsdmVzLgpBIHRva2VuIG5ldmVyIHVzZWQgYnkgdGhpcyBjb250cmFjdCByZXBvcnRzIGAwYCBsaWFiaWxpdGllcy4AAAAAAAAIc29sdmVuY3kAAAABAAAAAAAAAAV0b2tlbgAAAAAAABMAAAABAAAD7QAAAAIAAAALAAAACw==",
        "AAAAAAAAA65BZGRzIGBhbW91bnRgIHRvIGEgcG9vbGVkIGVzY3JvdyBmcm9tIGBwYXllcmAgKGlzc3VlICMxMTMsCmRvY3MvYWRyLzAwMTEpLiBQZXJtaXNzaW9ubGVzcyDigJQgYW55b25lIG1heSBmdW5kIOKAlCBidXQgZXZlcnkKY29udHJpYnV0aW9uOgotIG11c3QgYmUgYSBwb3NpdGl2ZSBhbW91bnQgKGBJbnZhbGlkQW1vdW50YCk7Ci0gaXMgYWNjZXB0ZWQgb25seSB3aGlsZSB0aGUgZXNjcm93IGlzIGBGdW5kZWRgIGFuZCB0aGUgbGVkZ2VyCnRpbWVzdGFtcCBpcyBzdHJpY3RseSBiZWZvcmUgdGhlIGZ1bmRpbmcgZGVhZGxpbmUKKGBGdW5kaW5nRGVhZGxpbmVQYXNzZWRgIGFmdGVyIGl0IOKAlCBsYXRlIG1vbmV5IGNhbiBuZXZlciBjaGFuZ2UgYQpyb3VuZCdzIG91dGNvbWUpOwotIG1heSBub3QgcHVzaCB0aGUgcG9vbGVkIHRvdGFsIHBhc3QgdGhlIGZ1bmRpbmcgdGFyZ2V0CihgRnVuZGluZ1RhcmdldFJlYWNoZWRgIOKAlCBvdmVyZnVuZGluZyBpcyByZWplY3RlZCwgbm90IHJlZnVuZGVkKTsKLSBpcyBwdWxsZWQgZnJvbSBgcGF5ZXJgIHVuZGVyIGBwYXllci5yZXF1aXJlX2F1dGgoKWAgYW5kIHZlcmlmaWVkCndpdGggdGhlIHNhbWUgZXhhY3QgYmFsYW5jZS1kZWx0YSBjaGVjayBhcyBjcmVhdGlvbgooYEJhbGFuY2VNaXNtYXRjaGAgaWYgdGhlIGNvbnRyYWN0J3MgYmFsYW5jZSBkaWRuJ3QgcmlzZSBieQpleGFjdGx5IGBhbW91bnRgKTsKLSBpcyByZWNvcmRlZCBhZ2FpbnN0IGBwYXllcmAgb25seSwgYWNjdW11bGF0aW5nIGFjcm9zcyByZXBlYXRlZApjb250cmlidXRpb25zIGFuZCBuZXZlciB0b3VjaGluZyBvdGhlciBwYXllcnMnIHJlY29yZHMuCkFjY291bnRpbmcgaXMgdXBkYXRlZCBvbmx5IGFmdGVyIHRoZSB0cmFuc2ZlciBpcyB2ZXJpZmllZCwgc28gYQpmYWlsZWQgY29udHJpYnV0aW9uIHJlY29yZHMgbm90aGluZyAoaW52YXJpYW50IEk0KS4AAAAAAApjb250cmlidXRlAAAAAAADAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAATdSZWFkLW9ubHk6IHRoZSBpbW11dGFibGUgZnVuZGluZyBjb25maWcgb2YgYSBwb29sZWQgZXNjcm93LiBUaGUKYWdncmVnYXRlIGZ1bmRlZCBhbW91bnQgaXMgdGhlIGVzY3JvdydzIGBhbW91bnRgIGZyb20gYGdldF9lc2Nyb3dgOwphIHJvdW5kIGlzIGZhaWxlZCB3aGVuIGBub3cgPj0gZnVuZGluZ19kZWFkbGluZWAgYW5kIGBhbW91bnQgPApmdW5kaW5nX3RhcmdldGAgKHRoZW4gYGNsYWltX3JlZnVuZGAgaXMgb3BlbiB0byBlYWNoIGNvbnRyaWJ1dG9yKS4KRXJyb3JzIGBOb3RQb29sZWRgIG9uIGEgbm9uLXBvb2xlZCBvciB1bmtub3duIGlkLgAAAAAKZ2V0X3Bvb2xlZAAAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAApQb29sZWREYXRhAAAAAAAD",
        "AAAAAAAAA0JQdWxsLWJhc2VkIHJlZnVuZCAoaXNzdWUgIzExMywgZG9jcy9hZHIvMDAxMSk6IHBheXMgYGNvbnRyaWJ1dG9yYApleGFjdGx5IHRoZSBhbW91bnQgcmVjb3JkZWQgYWdhaW5zdCB0aGF0IGFkZHJlc3MsIG9uY2UuIEF2YWlsYWJsZQpvbmx5IGZvciBhICpmYWlsZWQqIGZ1bmRpbmcgcm91bmQg4oCUIHRoZSBmdW5kaW5nIGRlYWRsaW5lIGhhcyBwYXNzZWQKd2l0aCB0aGUgcG9vbGVkIHRvdGFsIHN0aWxsIGJlbG93IHRoZSB0YXJnZXQgKGBSZWZ1bmROb3RPcGVuYApvdGhlcndpc2UpIOKAlCBhbmQgb25seSB3aGlsZSB0aGUgZXNjcm93IGhhcyBub3QgYmVlbiByZWxlYXNlZAooYE5vdEZ1bmRlZGAgYWZ0ZXJ3YXJkczogcmVsZWFzZWQgZnVuZHMgY2FuIG5ldmVyIGJlIGNsYWltZWQpLgpFYWNoIGNsYWltIGlzIE8oMSkgd29yayDigJQgbm8gcGF0aCBpdGVyYXRlcyBjb250cmlidXRvcnMg4oCUIGFuZCBpdHMKb3duIGF1dGhvcml6YXRpb246IG5vIG9uZSBjYW4gY2xhaW0gb24gYW5vdGhlciBjb250cmlidXRvcidzCmJlaGFsZiAoYE5vQ29udHJpYnV0aW9uYCBmb3IgYW4gYWRkcmVzcyB3aXRoIG5vIHJlY29yZCksIGEgc2Vjb25kCmNsYWltIGZhaWxzIGBBbHJlYWR5UmVmdW5kZWRgLCBhbmQgdGhlIG9yZGVyIG9mIGNsYWltcyBjYW4gbmV2ZXIKY2hhbmdlIGFueW9uZSdzIGVudGl0bGVtZW50LiBDaGVja3MtZWZmZWN0cy1pbnRlcmFjdGlvbnM6IHRoZQpgcmVmdW5kZWRgIGZsYWcgYW5kIHRoZSBwb29sZWQgdG90YWwgYXJlIHdyaXR0ZW4gYmVmb3JlIHRoZQp0cmFuc2ZlciwgYW5kIGEgZmFpbGluZyB0cmFuc2ZlciByb2xscyB0aGUgd2hvbGUgY2xhaW0gYmFjay4AAAAAAAxjbGFpbV9yZWZ1bmQAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAtjb250cmlidXRvcgAAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAARRSZWFkLW9ubHk6IG9uZSBjb250cmlidXRvcidzIHJlY29yZCBvbiBhIHBvb2xlZCBlc2Nyb3cg4oCUIHRoZSBleGFjdAphbW91bnQgdGhleSBjYW4gY2xhaW0gYmFjayBmcm9tIGEgZmFpbGVkIHJvdW5kLCBhbmQgd2hldGhlciBpdCBoYXMKYWxyZWFkeSBiZWVuIGNsYWltZWQuIGBOb25lYCBtZWFucyB0aGUgYWRkcmVzcyBuZXZlciBjb250cmlidXRlZC4KRXJyb3JzIGBOb3RGb3VuZGAgb24gYW4gdW5rbm93biBpZCBhbmQgYE5vdFBvb2xlZGAgb24gYQpub24tcG9vbGVkIGVzY3Jvdy4AAAAQZ2V0X2NvbnRyaWJ1dGlvbgAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAAC2NvbnRyaWJ1dG9yAAAAABMAAAABAAAD6QAAA+gAAAfQAAAADENvbnRyaWJ1dGlvbgAAAAM=",
        "AAAAAAAAAQZDbG9zZXMgYSBmYWlsZWQgcG9vbGVkIHJvdW5kIHRoYXQgaGFkIG5vIGNvbnRyaWJ1dGlvbnMuIEEgcm91bmQgd2l0aApjb250cmlidXRpb25zIHJlYWNoZXMgdGhlIHNhbWUgdGVybWluYWwgc3RhdGUgb24gdGhlIGZpbmFsIGNsYWltOwp0aGlzIHBlcm1pc3Npb25sZXNzIHBhdGggaGFuZGxlcyB0aGUgemVyby1jb250cmlidXRpb24gY2FzZSBiZWNhdXNlCnRoZXJlIGlzIG5vIGNvbnRyaWJ1dG9yIGNhbGwgdGhhdCBjb3VsZCBvdGhlcndpc2UgY2xvc2UgaXQuAAAAAAASY2xvc2VfZmFpbGVkX3JvdW5kAAAAAAABAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA1ZDcmVhdGVzIGEgcG9vbGVkIGVzY3JvdyBmdW5kZWQgYnkgbWFueSBwYXllcnMgKGlzc3VlICMxMTMsCmRvY3MvYWRyLzAwMTEpLiBgY3JlYXRvcmAgc2V0cyB0aGUgZGVhbCDigJQgcGF5ZWUsIHRva2VuLCByZWxlYXNlciwKb3BhcXVlIGBjb25kaXRpb25fcmVmYCwgYW4gZXhwbGljaXQgYGZ1bmRpbmdfdGFyZ2V0YCAoPiAwKSBhbmQgYQpgZnVuZGluZ19kZWFkbGluZWAgKHVuaXggc2Vjb25kcywgc3RyaWN0bHkgaW4gdGhlIGZ1dHVyZSkg4oCUIGJ1dApmdW5kcyBub3RoaW5nIGF0IGNyZWF0aW9uOiBgRXNjcm93RGF0YS5hbW91bnRgIHN0YXJ0cyBhdCAwIGFuZCBncm93cwphcyBjb250cmlidXRvcnMgY2FsbCBgY29udHJpYnV0ZWAuIFJlbGVhc2UgYmVjb21lcyBwb3NzaWJsZSBvbmx5Cm9uY2UgY29udHJpYnV0aW9ucyByZWFjaCB0aGUgdGFyZ2V0IGV4YWN0bHk7IGlmIHRoZSBkZWFkbGluZSBwYXNzZXMKZmlyc3QsIHRoZSByb3VuZCBoYXMgZmFpbGVkIGFuZCBldmVyeSBjb250cmlidXRvciBwdWxscyB0aGVpciBvd24KcmVjb3JkZWQgYW1vdW50IGJhY2sgd2l0aCBgY2xhaW1fcmVmdW5kYC4gYGNyZWF0b3JgIGlzIHN0b3JlZCBhcwp0aGUgZXNjcm93J3MgYHBheWVyYCAoY28tYXV0aG9yaXphdGlvbiBmb3IgYHJvdGF0ZV9yZWxlYXNlcmAgb25seSkKYW5kIGFzIHRoZSBgcmVmdW5kX3RvYCBwbGFjZWhvbGRlcjsgbm8gcHVzaCByZWZ1bmQgcGF0aCBleGlzdHMgZm9yCnBvb2xlZCBlc2Nyb3dzLiBObyBgcmVmdW5kX2FmdGVyYCwgbm8gYWNjZXB0YW5jZSBnYXRlLCBubyBjYWxsYmFjazoKcG9vbGVkIHNldHRsZW1lbnQgdXNlcyB0aGUgc3RvcmVkIHJlbGVhc2VyIHNldCBhbmQgdGhyZXNob2xkLgAAAAAAFGNyZWF0ZV9wb29sZWRfZXNjcm93AAAABwAAAAAAAAAHY3JlYXRvcgAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAOZnVuZGluZ190YXJnZXQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAAEGZ1bmRpbmdfZGVhZGxpbmUAAAAGAAAAAQAAA+kAAAAGAAAAAw==",
        "AAAAAAAAAYZQb29sZWQtZXNjcm93IHZhcmlhbnQgc2V0dGxlZCBieSBhbiBNLW9mLU4gcmVsZWFzZXIgc2V0IChpc3N1ZSAjMjkwKS4KVGFrZXMgdGhlIHNhbWUgZnVuZGluZyBydWxlcyBhcyBgY3JlYXRlX3Bvb2xlZF9lc2Nyb3dgLCB3aXRoCmByZWxlYXNlcnNgL2B0aHJlc2hvbGRgIHZhbGlkYXRlZCBieSB0aGUgc2hhcmVkIGBjaGVja19yZWxlYXNlcl9zZXRgOwphIGZ1bGx5IGZ1bmRlZCByb3VuZCByZXF1aXJlcyBgdGhyZXNob2xkYCBhcHByb3ZhbHMgdGhyb3VnaApgcmVsZWFzZV93aXRoX2FwcHJvdmFsc2AuIFB1c2ggcmVmdW5kcyBzdGF5IHVuYXZhaWxhYmxlLCBzbyBmYWlsZWQKcm91bmRzIGFyZSBzdGlsbCByZWZ1bmRlZCBwZXIgY29udHJpYnV0b3Igd2l0aCBgY2xhaW1fcmVmdW5kYC4AAAAAABtjcmVhdGVfcG9vbGVkX3F1b3J1bV9lc2Nyb3cAAAAACAAAAAAAAAAHY3JlYXRvcgAAAAATAAAAAAAAAAVwYXllZQAAAAAAABMAAAAAAAAABXRva2VuAAAAAAAAEwAAAAAAAAAOZnVuZGluZ190YXJnZXQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAlyZWxlYXNlcnMAAAAAAAPqAAAAEwAAAAAAAAAJdGhyZXNob2xkAAAAAAAABAAAAAAAAAAQZnVuZGluZ19kZWFkbGluZQAAAAYAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAWRDcmVhdGVzIGEgcG9vbGVkIGVzY3JvdyB3aXRoIGFuIG9wdGlvbmFsIHJlbGVhc2UgZGVhZGxpbmUgKGlzc3VlICMyODgpLgpJZiBgcmVsZWFzZV9kZWFkbGluZWAgaXMgc2V0LCBpdCBtdXN0IGJlIHN0cmljdGx5IGFmdGVyIGBmdW5kaW5nX2RlYWRsaW5lYC4KV2hlbiB0aGUgcmVsZWFzZSBkZWFkbGluZSBwYXNzZXMgb24gYSBmdWxseSBmdW5kZWQgcG9vbCB3aXRob3V0IHJlbGVhc2UsCmNvbnRyaWJ1dG9ycyBtYXkgcHVsbCB0aGVpciBjb250cmlidXRpb25zIGJhY2sgd2l0aCBgY2xhaW1fcmVmdW5kYCwKZW5zdXJpbmcgdGhhdCBhIGxvc3QgcmVsZWFzZXIga2V5IGRvZXMgbm90IGxvY2sgcG9vbCBmdW5kcyBmb3JldmVyLgAAAB5jcmVhdGVfcG9vbGVkX3JlbGVhc2VfZGVhZGxpbmUAAAAAAAgAAAAAAAAAB2NyZWF0b3IAAAAAEwAAAAAAAAAFcGF5ZWUAAAAAAAATAAAAAAAAAAV0b2tlbgAAAAAAABMAAAAAAAAADmZ1bmRpbmdfdGFyZ2V0AAAAAAALAAAAAAAAAA1jb25kaXRpb25fcmVmAAAAAAAAEAAAAAAAAAAIcmVsZWFzZXIAAAATAAAAAAAAABBmdW5kaW5nX2RlYWRsaW5lAAAABgAAAAAAAAAQcmVsZWFzZV9kZWFkbGluZQAAA+gAAAAGAAAAAQAAA+kAAAAGAAAAAw==",
        "AAAAAAAAAhhQYXlzIGBwYXllZV9hbW91bnRgIG9mIGEgZnVuZGVkIGVzY3JvdyB0byBpdHMgcGF5ZWUgYW5kIHJldHVybnMgdGhlIHJlc3QKdG8gaXRzIHJlZnVuZCBkZXN0aW5hdGlvbiAoYHJlZnVuZF90b2AsIHRoZSBwYXllciB1bmxlc3Mgc2V0IGF0IGNyZWF0aW9uKS4KQSBzaW5nbGUgcmVsZWFzZXIgYXV0aG9yaXplcyB0aGUgc3BsaXQ7IHF1b3J1bSBlc2Nyb3dzIG11c3QgdXNlIHRoZQphcHByb3ZhbCBwYXRoLiBBcHBsaWVzIHRoZSBzYW1lIHJlbGVhc2UtdGltZSBhbmQgYWNjZXB0YW5jZSBnYXRlcyBhcwpgcmVsZWFzZWAsIHNvIGEgc3BsaXQgY2FuIG5ldmVyIGJ5cGFzcyB0aGVtLiBgcGF5ZWVfYW1vdW50YCBpcyBncm9zczoKYSBwcm90b2NvbCBmZWUsIGlmIHNldCwgY29tZXMgb3V0IG9mIHRoZSBwYXllZSdzIHNoYXJlIG9ubHkgYW5kIHRoZQpyZWZ1bmRlZCBwYXJ0IGlzIG5ldmVyIGNoYXJnZWQgKGRvY3MvYWRyLzAwMTApLiBTdHJlYW1lZCBhbmQKbXVsdGktcGF5ZWUgZXNjcm93cyBhbnN3ZXIgYFNldHRsZW1lbnROb3RTdXBwb3J0ZWRgLgAAAAZzZXR0bGUAAAAAAAMAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAABmNhbGxlcgAAAAAAEwAAAAAAAAAMcGF5ZWVfYW1vdW50AAAACwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAHVBZGRzIGZ1bmRzIHRvIGEgZnVuZGVkIGVzY3JvdyB3aXRob3V0IGNoYW5naW5nIGl0cyBwYXJ0aWVzIG9yIGlkLgpPbmx5IGl0cyBvcmlnaW5hbCBwYXllciBtYXkgYXV0aG9yaXplIHRoZSB0cmFuc2Zlci4AAAAAAAAGdG9wX3VwAAAAAAADAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAqBSZWFkLW9ubHkgYWNjZXNzb3IgZm9yIGV2ZXJ5dGhpbmcgc3RvcmVkIGFib3V0IGBlc2Nyb3dfaWRgIOKAlCBwYXllciwKcGF5ZWUsIHRva2VuLCBhbW91bnQsIGBjb25kaXRpb25fcmVmYCwgc3RhdHVzLCB0aGUgcmVsZWFzZXIgc2V0IHdpdGgKaXRzIHRocmVzaG9sZCwgYHJlZnVuZF9hZnRlcmAsIGByZWZ1bmRfdG9gIGFuZCB0aGUgb3B0aW9uYWwgZmVlCihgZmVlX3JlY2lwaWVudGAvYGZlZV9icHNgLCBleGFjdGx5IGFzIGRlY2xhcmVkIGF0IGNyZWF0aW9uKS4gRXhpc3RzCnNvIHBheWVlcyBhbmQgaW50ZWdyYXRvcnMgY2FuIGNoZWNrIHdobyBjYW4gc2V0dGxlLCB3aGVuLCB3aGVyZSBhCnJlZnVuZCBnb2VzIGFuZCB0aGUgZXhhY3QgZmVlIGJlZm9yZSByZWx5aW5nIG9uIGEgYEZ1bmRlZGAgZXNjcm93Cihkb2NzL2Fkci8wMDA0LCB0aHJlYXQgbW9kZWwgVDg7IGRvY3MvYWRyLzAwMTApLiBFcnJvcnMgb24gYW4KdW5rbm93biBpZC4gT25seSBgRnVuZGVkYCBlc2Nyb3dzIGhhdmUgYSBmdWxsIHJlY29yZDogb25jZSBzZXR0bGVkIGl0CmlzIHJlY2xhaW1lZCAoZG9jcy9hZHIvMDAxMykgYW5kIHRoaXMgcmV0dXJucyBgTm90Rm91bmRgIOKAlCB1c2UKYGdldF9zdGF0dXNgIGZvciBhIHNldHRsZWQgaWQgYW5kIHRoZSBzZXR0bGVtZW50IGV2ZW50IGZvciBpdHMgaGlzdG9yeS4AAAAKZ2V0X2VzY3JvdwAAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAApFc2Nyb3dEYXRhAAAAAAAD",
        "AAAAAAAAAO9SZWFkLW9ubHkgc3RhdHVzIHF1ZXJ5LiBSZWFkcyB0aGUgbGlnaHR3ZWlnaHQgYFN0YXR1c2AgZW50cnksIHdoaWNoCm91dGxpdmVzIHRoZSBmdWxsIHJlY29yZDogYSBzZXR0bGVkIGVzY3JvdyBrZWVwcyBhbnN3ZXJpbmcgYWZ0ZXIgaXRzCnJlY29yZCBpcyByZWNsYWltZWQgKGRvY3MvYWRyLzAwMTMpLCBzbyBgTm90Rm91bmRgIG1lYW5zIGV4YWN0bHkgb25lCnRoaW5nOiB0aGlzIGlkIHdhcyBuZXZlciBjcmVhdGVkLgAAAAAKZ2V0X3N0YXR1cwAAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAAxFc2Nyb3dTdGF0dXMAAAAD",
        "AAAAAAAAAQhSZWFkcyB1cCB0byBgTUFYX0dFVF9FU0NST1dTYCBmdW5kZWQgZXNjcm93IHJlY29yZHMgaW4gb25lIGNhbGwuClVua25vd24gaWRzIGFuZCBzZXR0bGVkIGlkcyB3aG9zZSBmdWxsIHJlY29yZHMgd2VyZSByZWNsYWltZWQgcmV0dXJuCmBOb25lYDsgdXNlIGBnZXRfc3RhdHVzYCBmb3IgYSBzZXR0bGVkIGlkJ3MgdGVybWluYWwgc3RhdHVzLiBUaGUKb3Zlci1jYXAgY2FzZSByZXR1cm5zIGBCYXRjaFRvb0xhcmdlYCBiZWZvcmUgYW55IHBlcnNpc3RlbnQgcmVhZC4AAAALZ2V0X2VzY3Jvd3MAAAAAAQAAAAAAAAADaWRzAAAAA+oAAAAGAAAAAQAAA+kAAAPqAAAD6AAAB9AAAAAKRXNjcm93RGF0YQAAAAAAAw==",
        "AAAAAAAAAJ5SZXR1cm5zIHRoZSBuZXh0IGlkIHRoYXQgYSBjcmVhdGlvbiBlbnRyeSBwb2ludCB3aWxsIGFzc2lnbi4gSXQgaXMgYQpyZWFkLW9ubHkgdmlldyBvZiB0aGUgaW5zdGFuY2UgY291bnRlcjsgYW4gdW5kZXBsb3llZCBvciB1bnRvdWNoZWQKY29udHJhY3QgcmVwb3J0cyB6ZXJvLgAAAAAADm5leHRfZXNjcm93X2lkAAAAAAAAAAAAAQAAAAY=",
        "AAAAAAAAALpSZXR1cm5zIHRoZSBlc2Nyb3cgaWQgaW5kZXhlZCBmb3IgYSB1bmlxdWVuZXNzLWVuYWJsZWQgYChwYXllciwKY29uZGl0aW9uX3JlZilgIHBhaXIsIGlmIG9uZSBleGlzdHMuIFRoZSBpbmRleCBpcyByZXRhaW5lZCB0aHJvdWdoCnNldHRsZW1lbnQgYW5kIGV4cGlyZXMgd2l0aCBpdHMgcGVyc2lzdGVudCBzdG9yYWdlIFRUTC4AAAAAABFnZXRfdW5pcXVlX2VzY3JvdwAAAAAAAAIAAAAAAAAABXBheWVyAAAAAAAAEwAAAAAAAAANY29uZGl0aW9uX3JlZgAAAAAAABAAAAABAAAD6AAAAAY=",
        "AAAAAAAAAHhUcmFuc2ZlcnMgdmVzdGVkIHRva2VucyB0byB0aGUgcGF5ZWUgYW5kIHJlZHVjZXMgdGhlIHJlbWFpbmluZwplc2Nyb3cgYW1vdW50IGFuZCBwZXItdG9rZW4gbGlhYmlsaXR5IGJ5IHRoZSBzYW1lIGFtb3VudC4AAAAId2l0aGRyYXcAAAACAAAAAAAAAAllc2Nyb3dfaWQAAAAAAAAGAAAAAAAAAAVwYXllZQAAAAAAABMAAAABAAAD6QAAAAsAAAAD",
        "AAAAAAAAAEZSZXR1cm5zIGN1cnJlbnQgdmVzdGVkLCB3aXRoZHJhd24sIGFuZCBjbGFpbWFibGUgYW1vdW50cyBmb3IgYSBzdHJlYW0uAAAAAAALZ2V0X3Zlc3RpbmcAAAAAAQAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAEAAAPpAAAH0AAAAAtWZXN0aW5nSW5mbwAAAAAD",
        "AAAAAAAAAXdNb3ZlcyBvbmUgb3JkaW5hcnkgZnVuZGVkIGVzY3JvdyB0byBhIHRydXN0ZWQgbmV3ZXIgZGVwbG95bWVudC4KClRoZSBwYXllciBhbmQgdGhlIHNvbGUgcmVsZWFzZXIgYm90aCBhdXRob3JpemUgdGhpcyBvcGVyYXRpb24uIFRoZQpyZWNlaXZlciBjYWxscyBgaW1wb3J0X2Zyb21gIG9uIHRoZSBkZXN0aW5hdGlvbiwgd2hpY2ggdHJhbnNmZXJzIHRoZQpleGFjdCB0b2tlbiBiYWxhbmNlIGFuZCBzdG9yZXMgdGhlIHNhbWUgZXNjcm93IHRlcm1zLiBTb3JvYmFuIG1ha2VzIHRoZQpuZXN0ZWQgY2FsbCBhdG9taWM6IGlmIGltcG9ydCwgdHJhbnNmZXIsIG9yIGFueSB2YWxpZGF0aW9uIGZhaWxzLCB0aGUKc291cmNlIGVzY3JvdyByZW1haW5zIHVudG91Y2hlZC4AAAAACWV4cG9ydF90bwAAAAAAAAIAAAAAAAAACWVzY3Jvd19pZAAAAAAAAAYAAAAAAAAADG5ld19jb250cmFjdAAAABMAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAQNJbXBvcnRzIGFuIGVzY3JvdyBvbmx5IHdoZW4gY2FsbGVkIGJ5IGFuIGV4cGxpY2l0bHkgdHJ1c3RlZCBzb3VyY2UKZGVwbG95bWVudC4gYHNvdXJjZS5yZXF1aXJlX2F1dGgoKWAgaXMgaW50ZW50aW9uYWw6IGl0IHByZXZlbnRzIGFuCmV4dGVybmFsbHkgc3VwcGxpZWQgc291cmNlIGFkZHJlc3MgZnJvbSBiZWluZyB1c2VkIHRvIG1pbnQgYSBmYWtlCmVzY3JvdywgZXZlbiBpZiBhIGNhbGxlciBrbm93cyBhbiBhZGRyZXNzIG9uIHRoZSBhbGxvd2xpc3QuAAAAAAtpbXBvcnRfZnJvbQAAAAADAAAAAAAAAAZzb3VyY2UAAAAAABMAAAAAAAAAEHNvdXJjZV9lc2Nyb3dfaWQAAAAGAAAAAAAAAARkYXRhAAAH0AAAAApFc2Nyb3dEYXRhAAAAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAL9RdW9ydW0gY291bnRlcnBhcnQgb2YgW2BleHBvcnRfdG9gXS4gRXZlcnkgcmVsZWFzZXIgaW4gYGFwcHJvdmVyc2AKYXV0aG9yaXplcyB0aGUgZXhhY3QgaW52b2NhdGlvbiwgYXQgbGVhc3QgdGhlIHN0b3JlZCB0aHJlc2hvbGQgbXVzdCBiZQpwcmVzZW50LCBhbmQgdGhlIHBheWVyIGFsc28gYXV0aG9yaXplcyB0aGUgbWlncmF0aW9uLgAAAAAYZXhwb3J0X3RvX3dpdGhfYXBwcm92YWxzAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAMbmV3X2NvbnRyYWN0AAAAEwAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAAWlGdW5kcyB0aGUgbmV4dCBkdWUgcGVyaW9kIG9mIGEgc2NoZWR1bGUuIEFueW9uZSBtYXkgY2FsbCBpdCAoYQprZWVwZXIpOiB0aGUgcGF5ZXIncyBhbGxvd2FuY2UgaXMgdGhlIGF1dGhvcml6YXRpb24sIHNvIG5laXRoZXIKdGhlIGtlZXBlciBub3IgdGhlIHBheWVyIHNpZ25zLiBFeGFjdGx5IG9uZSBwZXJpb2QgaXMgZnVuZGVkIHBlcgpjYWxsIOKAlCBhIGxhdGUgdHJpZ2dlciBuZXZlciBjcmVhdGVzIHNldmVyYWwgcGVyaW9kcyBhdCBvbmNlOyB0aGUKbmV4dCBwZXJpb2Qgc2ltcGx5IGJlY29tZXMgZHVlIGltbWVkaWF0ZWx5IGFuZCBuZWVkcyBhbm90aGVyIGNhbGwuClJldHVybnMgdGhlIG5ldyBwZXJpb2QgZXNjcm93J3MgaWQuAAAAAAAACWZ1bmRfbmV4dAAAAAAAAAEAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAABAAAD6QAAAAYAAAAD",
        "AAAAAAAAADJSZWFkLW9ubHkgYWNjZXNzb3IgZm9yIGEgc2NoZWR1bGUncyBzdG9yZWQgcmVjb3JkLgAAAAAADGdldF9zY2hlZHVsZQAAAAEAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAABAAAD6QAAB9AAAAARUmVjdXJyaW5nU2NoZWR1bGUAAAAAAAAD",
        "AAAAAAAAAIJDYW5jZWxzIGEgc2NoZWR1bGUuIE9ubHkgdGhlIHBheWVyLCB3aG8gbXVzdCBhdXRob3JpemUuIFBlcmlvZAplc2Nyb3dzIGFscmVhZHkgY3JlYXRlZCBhcmUgaW5kZXBlbmRlbnQgcmVjb3JkcyBhbmQgYXJlIHVuYWZmZWN0ZWQuAAAAAAAPY2FuY2VsX3NjaGVkdWxlAAAAAAIAAAAAAAAAC3NjaGVkdWxlX2lkAAAAAAYAAAAAAAAABXBheWVyAAAAAAAAEwAAAAEAAAPpAAAAAgAAAAM=",
        "AAAAAAAAAWxSZWNvcmRzIGEgcmVjdXJyaW5nIGZ1bmRpbmcgc2NoZWR1bGUuIE5vdGhpbmcgaXMgZnVuZGVkIHlldDogdGhlCnBheWVyIGdyYW50cyB0aGUgYWxsb3dhbmNlIHNlcGFyYXRlbHksIHdpdGggdGhlIHRva2VuJ3Mgb3duCmBhcHByb3ZlYCwgdXAgdG8gd2hhdGV2ZXIgY2FwIHRoZXkgY2hvb3NlLiBUaGUgZmlyc3QgcGVyaW9kIGlzIGR1ZQphdCBgZmlyc3RfZHVlYDsgYSBgZmlyc3RfZHVlYCBhbHJlYWR5IHBhc3NlZCBtZWFucyB0aGUgZmlyc3QKYGZ1bmRfbmV4dGAgbWF5IHJ1biBpbW1lZGlhdGVseS4gTGlrZSBldmVyeSBkZXBvc2l0IHBhdGgsIHRoaXMgaXMKZ2F0ZWQgYnkgdGhlIGVtZXJnZW5jeSBwYXVzZSAoZG9jcy9hZHIvMDAxMSkuAAAAD2NyZWF0ZV9zY2hlZHVsZQAAAAAKAAAAAAAAAAVwYXllcgAAAAAAABMAAAAAAAAABXBheWVlAAAAAAAAEwAAAAAAAAAFdG9rZW4AAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAADWNvbmRpdGlvbl9yZWYAAAAAAAAQAAAAAAAAAAhyZWxlYXNlcgAAABMAAAAAAAAAFHJlZnVuZF9hZnRlcl9zZWNvbmRzAAAD6AAAAAYAAAAAAAAADnBlcmlvZF9zZWNvbmRzAAAAAAAGAAAAAAAAAA10b3RhbF9wZXJpb2RzAAAAAAAABAAAAAAAAAAJZmlyc3RfZHVlAAAAAAAABgAAAAEAAAPpAAAABgAAAAM=",
        "AAAAAAAAAWNSb3RhdGVzIGEgZnVuZGVkIGVzY3JvdydzIHJlbGVhc2VyLiBCb3RoIHRoZSBjdXJyZW50IHJlbGVhc2VyIGFuZApwYXllciBtdXN0IGF1dGhvcml6ZSB0aGUgY2hhbmdlOyB0aGUgcGF5ZXIncyBjb25zZW50IHByZXZlbnRzIGEKY29tcHJvbWlzZWQgcmVsZWFzZXIgZnJvbSBzaWxlbnRseSBhcHBvaW50aW5nIGFuIGF0dGFja2VyLiBUaGUKcmVwbGFjZW1lbnQgY2Fubm90IGJlIHRoZSBjdXJyZW50IHJlbGVhc2VyIChhIG5vLW9wIHJvdGF0aW9uIHdvdWxkCnJld3JpdGUgdGhlIHNhbWUgZGF0YSBhbmQgZW1pdCBhIG1pc2xlYWRpbmcgYHJvdGF0ZWAgZXZlbnQpLCB0aGUKY29udHJhY3QgaXRzZWxmLCBvciB0aGUgcGF5ZWUuAAAAAA9yb3RhdGVfcmVsZWFzZXIAAAAAAwAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAGY2FsbGVyAAAAAAATAAAAAAAAAAxuZXdfcmVsZWFzZXIAAAATAAAAAQAAA+kAAAACAAAAAw==",
        "AAAAAAAAA25Sb3RhdGVzIG9uZSBtZW1iZXIgb2YgYW4gTS1vZi1OIHJlbGVhc2VyIHNldCAoaXNzdWUgIzI5NCwgQURSIDAwMDkpLgpUaGUgZXNjcm93IG11c3QgYmUgYEZ1bmRlZGAuIEF0IGxlYXN0IGB0aHJlc2hvbGRgIGRpc3RpbmN0IG1lbWJlcnMKb2YgdGhlIGN1cnJlbnQgc2V0IG11c3QgYXV0aG9yaXplIHRoaXMgZXhhY3QgaW52b2NhdGlvbgooYGNoZWNrX2FwcHJvdmFsc2ApLCBhbmQgdGhlIHN0b3JlZCBwYXllciBtdXN0IGF1dGhvcml6ZSB0b28g4oCUIHRoZQpwYXllcidzIGNvbnNlbnQgaXMgdGhlIHJlY292ZXJ5IGd1YXJkLCBhcyBpbiBzaW5nbGUgcm90YXRpb24uCgpUaGUgb3V0Z29pbmcgbWVtYmVyJ3MgYXBwcm92YWwgY291bnRzIHRvd2FyZCB0aGUgdGhyZXNob2xkOiBpdCBpcwpzdGlsbCBhIG1lbWJlciB1bnRpbCB0aGUgcm90YXRpb24gbGFuZHMsIGFuZCBleGNsdWRpbmcgaXQgd291bGQKbWFrZSByZWNvdmVyeSBpbXBvc3NpYmxlIHdoZW4gb25seSBgdGhyZXNob2xkYCBtZW1iZXJzIGNhbiBzaWduLgpJZiB0aGUgcGF5ZXIgaXMgYWxzbyBhIHJlbGVhc2VyLCBvbmUgc2lnbmF0dXJlIHNhdGlzZmllcyBib3RoCnJvbGVzLiBUaGUgc2V0IHNpemUgYW5kIHRocmVzaG9sZCBhcmUgdW5jaGFuZ2VkLCBzbwpgdGhyZXNob2xkIDw9IHJlbGVhc2Vycy5sZW4oKWAga2VlcHMgaG9sZGluZy4gYG9sZGAgbXVzdCBiZSBhCmN1cnJlbnQgbWVtYmVyOyBgbmV3YCBtdXN0IG5vdCBhbHJlYWR5IGJlIGEgbWVtYmVyLCBtdXN0IG5vdCBiZQp0aGUgY29udHJhY3QgaXRzZWxmLCBhbmQgbXVzdCBub3QgYmUgdGhlIHBheWVlLiBFbWl0cyB0aGUgc2FtZQpgcm90YXRlYCBldmVudCBhcyBzaW5nbGUgcm90YXRpb24sIGNhcnJ5aW5nIG9sZCBhbmQgbmV3LgAAAAAAHnJvdGF0ZV9yZWxlYXNlcl93aXRoX2FwcHJvdmFscwAAAAAABAAAAAAAAAAJZXNjcm93X2lkAAAAAAAABgAAAAAAAAAJYXBwcm92ZXJzAAAAAAAD6gAAABMAAAAAAAAADG9sZF9yZWxlYXNlcgAAABMAAAAAAAAADG5ld19yZWxlYXNlcgAAABMAAAABAAAD6QAAAAIAAAAD" ]),
      options
    )
  }
  public readonly fromJSON = {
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
        get_allowed_tokens: this.txFromJSON<Array<string>>,
        configure_migration_sources: this.txFromJSON<Result<void>>,
        pause: this.txFromJSON<Result<void>>,
        unpause: this.txFromJSON<Result<void>>,
        is_paused: this.txFromJSON<boolean>,
        get_pause_admin: this.txFromJSON<Option<string>>,
        accept: this.txFromJSON<Result<void>>,
        create_escrow: this.txFromJSON<Result<u64>>,
        create_escrows: this.txFromJSON<Result<Array<u64>>>,
        create_split_escrow: this.txFromJSON<Result<u64>>,
        create_streamed_escrow: this.txFromJSON<Result<u64>>,
        create_escrow_release_time: this.txFromJSON<Result<u64>>,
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
        next_escrow_id: this.txFromJSON<u64>,
        get_unique_escrow: this.txFromJSON<Option<u64>>,
        withdraw: this.txFromJSON<Result<i128>>,
        get_vesting: this.txFromJSON<Result<VestingInfo>>,
        export_to: this.txFromJSON<Result<u64>>,
        import_from: this.txFromJSON<Result<u64>>,
        export_to_with_approvals: this.txFromJSON<Result<u64>>,
        fund_next: this.txFromJSON<Result<u64>>,
        get_schedule: this.txFromJSON<Result<RecurringSchedule>>,
        cancel_schedule: this.txFromJSON<Result<void>>,
        create_schedule: this.txFromJSON<Result<u64>>,
        rotate_releaser: this.txFromJSON<Result<void>>,
        rotate_releaser_with_approvals: this.txFromJSON<Result<void>>
  }
}