#![no_std]
// `Escrow::create_escrow` and the `#[contractclient]`-generated `EscrowClient`
// methods mirror the deployed Soroban contract's 12-argument ABI.
#![allow(clippy::too_many_arguments)]

use soroban_sdk::{contractclient, contracterror, contracttype, Address, BytesN, Env, String, Vec};

/// The status values returned by the escrow contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    Funded,
    Released,
    Refunded,
    Cancelled,
    PartiallyReleased,
}

/// A direct release recipient and its share in basis points.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayeeShare {
    pub payee: Address,
    pub basis_points: u32,
}

/// The funded escrow record returned by `get_escrow`.
#[contracttype]
#[derive(Clone)]
pub struct EscrowData {
    pub payer: Address,
    pub payee: Address,
    pub token: Address,
    pub amount: i128,
    pub condition_ref: String,
    pub status: EscrowStatus,
    pub releasers: Vec<Address>,
    pub threshold: u32,
    pub refund_after: Option<u64>,
    pub payees: Vec<PayeeShare>,
    pub notify_payee: bool,
    pub requires_acceptance: bool,
    pub accepted_at: Option<u64>,
    pub refund_to: Address,
    pub release_not_before: Option<u64>,
    pub fee_recipient: Option<Address>,
    pub fee_bps: Option<u32>,
    pub attester: Option<BytesN<32>>,
    pub spender: Option<Address>,
}

/// Errors returned by the escrow contract.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    NotFound = 1,
    InvalidAmount = 2,
    Unauthorized = 3,
    NotFunded = 4,
    /// `refund_after` was not strictly in the future at creation — see
    /// docs/adr/0004: a deadline that has already passed would let
    /// anyone refund the escrow before the releaser could ever act.
    InvalidRefundAfter = 5,
    /// The contract's token balance didn't rise by exactly `amount`
    /// across `create_escrow`'s transfer (a lying or short-delivering
    /// token) — see docs/threat-model.md T5.
    BalanceMismatch = 6,
    /// `condition_ref` exceeded the maximum allowed length (currently
    /// 64 bytes) — see docs/threat-model.md T10 and ROADMAP.md Phase E5.
    /// Bounded to keep storage and event costs predictable; reject at
    /// creation so no on-chain storage is wasted on an oversized ref.
    ConditionRefTooLong = 7,
    /// `token` is not in the immutable deploy-time allowlist.
    DisallowedToken = 8,
    /// The opted-in payee callback returned an error or could not be
    /// invoked. The release transaction (including its transfer) rolls back.
    CallbackFailed = 9,
    /// `new_payee` is invalid: it is either the contract's own address
    /// or the payer's address. The contract address can never sign to
    /// accept a payout; the payer is excluded so a payer cannot redirect
    /// the release destination to themselves via a colluding payee.
    InvalidNewPayee = 37,
    Overflow = 12,
    /// The releaser set is empty, or `threshold` is 0 or larger than the
    /// number of releasers — see docs/adr/0007.
    InvalidThreshold = 13,
    /// More than `MAX_RELEASERS` (10) addresses were supplied at creation.
    TooManyReleasers = 14,
    /// Fewer distinct approvals were supplied than the escrow's threshold,
    /// or a single releaser tried to settle a quorum escrow through the
    /// single-caller entry point.
    ThresholdNotMet = 15,
    /// The same address appeared twice in one approval list. Duplicates
    /// never count twice toward the threshold.
    DuplicateApprover = 16,
    /// The same address appeared twice in the releaser set at creation.
    DuplicateReleaser = 17,
    AcceptanceRequired = 18,
    AcceptanceNotConfigured = 19,
    AlreadyAccepted = 20,
    /// The new releaser cannot be the escrow contract or payee.
    InvalidReleaser = 24,
    /// `refund_to` was the escrow contract's own address — funds sent
    /// there on refund could never be moved again (docs/adr/0009).
    InvalidRefundTo = 21,
    /// The configured release time is in the past or after the refund time.
    InvalidReleaseNotBefore = 22,
    /// Release was attempted before the configured time.
    ReleaseTooEarly = 23,
    /// A batch call was passed more than `MAX_BATCH_SIZE` items — see
    /// docs/adr/0012. Callers must chunk. Appended at the end so existing
    /// discriminants keep their on-chain values.
    BatchTooLarge = 25,
    /// `contribute`/`claim_refund`/`get_contribution` on a non-pooled
    /// escrow, or `get_pooled` on a non-pooled/unknown id — see
    /// docs/adr/0011.
    NotPooled = 26,
    /// A contribution arrived after the pooled escrow's funding deadline.
    /// Late contributions can never be accepted: the round's outcome
    /// (release vs per-contributor refunds) is fixed at the deadline.
    FundingDeadlinePassed = 27,
    /// A contribution would push the pooled total past the funding target
    /// (overfunding is rejected, not accepted), the target is already met,
    /// or a refund was claimed on a fully funded pooled escrow.
    FundingTargetReached = 28,
    /// `release` on a pooled escrow whose funded total is below the
    /// funding target — partial funding is never releasable.
    FundingIncomplete = 29,
    /// `claim_refund` before the funding deadline passed on a round that
    /// is still (or now fully) funded. Claims open only for a failed round.
    RefundNotOpen = 30,
    /// The same contributor tried to claim a refund twice.
    AlreadyRefunded = 31,
    /// `claim_refund` by an address with no recorded contribution.
    NoContribution = 32,
    /// `refund`/`refund_with_approvals`/`cancel`/`top_up` on a pooled
    /// escrow: pushing the whole pooled total to one address would violate
    /// per-contributor accounting. Pooled refunds are pull-based
    /// (`claim_refund`); pooled funding is `contribute`-only.
    NotSupportedForPooled = 33,
    /// The funding deadline was not strictly in the future at creation.
    InvalidFundingDeadline = 34,
    /// A split settlement amount is outside the escrowed range.
    InvalidSettlementAmount = 52,
    /// `settle` on a streamed (vesting) or multi-payee split escrow: those
    /// have their own settlement rules, so use `release`/`refund`.
    SettlementNotSupported = 53,
    /// The optional protocol fee was misconfigured at creation: `bps`
    /// above [`MAX_FEE_BPS`] (10 %), a recipient equal to the escrow
    /// contract itself, or an amount that would overflow the fee math —
    /// see docs/adr/0010.
    InvalidFee = 35,
    InvalidPayeeList = 41,
    TooManyPayees = 42,
    DuplicatePayee = 43,
    InvalidBasisPoints = 44,
    SplitAmountOverflow = 45,
    /// The contract's token balance is below the requested stream payout.
    PoolInsufficient = 47,
    /// `withdraw`/`get_vesting` on an escrow without a schedule.
    NotStreamed = 48,
    /// Invalid start/end order or cliff outside the schedule bounds.
    InvalidVestingSchedule = 49,
    /// No vested amount is left to withdraw.
    NothingToWithdraw = 50,
    /// Streams have a fixed total; `top_up` is rejected.
    StreamTopUpUnsupported = 51,
    /// The refund deadline is absent, already elapsed, or the replacement
    /// deadline is not strictly later than the current one (issue #41).
    InvalidRefundExtension = 46,
    /// An outbound release transfer failed; the funded escrow remains
    /// retryable and may still use its refund path.
    Undeliverable = 36,
    /// A deposit path was called while the emergency pause is on — see
    /// docs/adr/0011.
    Paused = 38,
    /// `pause` on an already-paused contract. The transition did not
    /// happen, so no event is emitted.
    AlreadyPaused = 39,
    /// `unpause` on a running contract. The transition did not happen, so
    /// no event is emitted.
    NotPaused = 40,
    /// `release_with_attestation` was called on an escrow with no
    /// `attester` configured (Phase E5, issue #42).
    AttesterNotConfigured = 54,
    /// `fund_next` before the next period is due (issue #115).
    ScheduleTooEarly = 55,
    /// `fund_next` after every period was funded (issue #115).
    ScheduleComplete = 56,
    /// `fund_next` or a second `cancel_schedule` on a cancelled schedule
    /// (issue #115).
    ScheduleCancelled = 57,
    /// The payer's allowance for this contract is below one period's
    /// amount — or has expired, which reads as zero (issue #115).
    AllowanceExhausted = 58,
    /// A schedule with a zero period or zero total periods (issue #115).
    InvalidSchedule = 59,
    /// A uniqueness-enabled creation reused a (payer, condition_ref) pair.
    DuplicateConditionRef = 60,
    /// The release deadline is not strictly after the funding deadline.
    InvalidReleaseDeadline = 61,
    /// `release_milestone` or `get_milestones` on an escrow without milestones.
    NotMilestone = 2100,
    /// Milestone schedule is empty, exceeds `MAX_MILESTONES`, has a non-positive tranche, overflows, or does not sum to `amount`.
    InvalidMilestoneSchedule = 2101,
    /// Milestone tranche index is out of bounds.
    InvalidMilestoneIndex = 2102,
    /// The requested milestone tranche was already released.
    MilestoneAlreadyReleased = 2103,
    /// Milestone escrows have a fixed schedule total; `top_up` is rejected.
    MilestoneTopUpUnsupported = 2104,
    /// The escrow can't be migrated: it isn't `Funded`, its terms are invalid,
    /// or it is pooled, streamed or milestone-based.
    MigrationNotAllowed = 11700,
    /// This deployment doesn't trust the source contract.
    MigrationInvalidSource = 11701,
    /// `transfer_payee` was called on a split escrow. Its payout shares are
    /// fixed at creation, so there is no single claim to reassign.
    SplitPayeeTransferUnsupported = 4501,
    /// A deposit path would leave the escrow above the deploy-time per-token
    /// maximum amount.
    TokenCapExceeded = 5600,
}

/// The stable cross-contract surface for the escrow's core lifecycle.
#[contractclient(name = "EscrowClient")]
pub trait Escrow {
    fn create_escrow(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
    ) -> Result<u64, Error>;

    fn get_status(env: Env, escrow_id: u64) -> Result<EscrowStatus, Error>;

    fn get_escrow(env: Env, escrow_id: u64) -> Result<EscrowData, Error>;

    fn release(env: Env, escrow_id: u64, caller: Address) -> Result<(), Error>;

    fn refund(env: Env, escrow_id: u64, caller: Address) -> Result<(), Error>;

    /// Read-only: returns the immutable token allowlist fixed at deployment
    /// (issue #299). An **empty** list means any token is accepted — the
    /// legacy behavior.
    fn get_allowed_tokens(env: Env) -> Vec<Address>;

    /// Semantic version of this contract interface and behavior.
    fn version(env: Env) -> String;

    /// Read-only: is the emergency pause currently blocking new deposits?
    fn is_paused(env: Env) -> bool;

    /// Read-only: returns `(balance, liabilities)` for the given token, the
    /// contract's token balance and the total it owes across open escrows.
    fn solvency(env: Env, token: Address) -> (i128, i128);

    /// Read-only: returns the next escrow ID that will be assigned.
    fn next_escrow_id(env: Env) -> u64;

    /// Read-only: returns the escrow data for the given IDs, in input order.
    /// Unknown and settled (reclaimed) IDs return `None`.
    fn get_escrows(env: Env, ids: Vec<u64>) -> Result<Vec<Option<EscrowData>>, Error>;

    /// Read-only: given a payer and condition_ref, returns the unique escrow ID
    /// if one was created with uniqueness enforcement, otherwise None.
    fn get_unique_escrow(env: Env, payer: Address, condition_ref: String) -> Option<u64>;

    /// Quorum release: releases an escrow that was created with multiple releasers,
    /// requiring approvals from `approvers`.
    fn release_with_approvals(
        env: Env,
        escrow_id: u64,
        approvers: Vec<Address>,
    ) -> Result<(), Error>;

    /// Quorum refund: refunds an escrow that was created with multiple releasers,
    /// requiring approvals from `approvers`.
    fn refund_with_approvals(
        env: Env,
        escrow_id: u64,
        approvers: Vec<Address>,
    ) -> Result<(), Error>;

    /// Top up: add additional funds to an existing escrow.
    fn top_up(env: Env, escrow_id: u64, payer: Address, amount: i128) -> Result<(), Error>;

    /// Accept: accept the payee role on an escrow created with requires_acceptance.
    fn accept(env: Env, escrow_id: u64, payee: Address) -> Result<(), Error>;

    /// Cancel: cancel an escrow created with requires_acceptance, returning
    /// funds to the payer.
    fn cancel(env: Env, escrow_id: u64, payer: Address) -> Result<(), Error>;
}
