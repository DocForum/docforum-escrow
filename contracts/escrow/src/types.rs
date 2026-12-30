//! Stored types, the `DataKey` storage keys and the pause/payee events.

use crate::*;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum EscrowStatus {
    Funded,
    Released,
    Refunded,
    // The payer withdrew the funds before the payee accepted — see
    // docs/adr/0010. Terminal, like `Released` and `Refunded`.
    Cancelled,
    // One or more milestone tranches have been released while at least one
    // tranche remains unreleased (issue #21, docs/adr/0016). Non-terminal.
    PartiallyReleased,
}

// What one `settle_many` operation does to its escrow (issue #29).
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SettleAction {
    // Same rules as `release`: pay the stored payee.
    Release,
    // Same rules as `refund`: return the funds to the stored `refund_to`.
    Refund,
}

// Direct recipient and share of a split release, in basis points.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayeeShare {
    pub payee: Address,
    pub basis_points: u32,
}

// Deployment-time maximum escrow amount for one token (issue #56). A token
// with no `TokenCap` entry is uncapped; the constructor fixes the list for the
// lifetime of the deployment (no setter).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TokenCap {
    pub token: Address,
    pub max_amount: i128,
}

#[contracttype]
#[derive(Clone)]
pub struct EscrowData {
    // Funder; also the default refund destination unless `refund_to` is set.
    pub payer: Address,
    pub payee: Address,
    pub token: Address,
    pub amount: i128,
    // Opaque public caller-supplied reference (never put private data here; T9).
    pub condition_ref: String,
    pub status: EscrowStatus,
    // Addresses permitted to settle this escrow (ADR 0002 / ADR 0007).
    pub releasers: Vec<Address>,
    // Distinct releasers required to authorize settlement (`1..=releasers.len()`).
    pub threshold: u32,
    // Optional unix timestamp after which anyone may refund to `refund_to` (ADR 0004).
    pub refund_after: Option<u64>,
    // Direct release recipients; ordinary escrows store one 10,000-bps share.
    pub payees: Vec<PayeeShare>,
    // Invoke `on_escrow_released` on a contract payee after release transfer.
    pub notify_payee: bool,
    // Whether release requires the payee's explicit acceptance.
    pub requires_acceptance: bool,
    // Ledger timestamp at which the payee accepted, if any.
    pub accepted_at: Option<u64>,
    // Immutable refund destination for every refund path; defaults to `payer` (ADR 0009).
    pub refund_to: Address,
    // Earliest ledger timestamp at which release is allowed.
    pub release_not_before: Option<u64>,
    // Optional protocol fee recipient paid at release only (ADR 0010).
    pub fee_recipient: Option<Address>,
    // Optional release fee in basis points (`<= MAX_FEE_BPS`), floor-rounded (ADR 0010).
    pub fee_bps: Option<u32>,
    // Optional ed25519 attester key for attestation-based release (issue #42).
    pub attester: Option<BytesN<32>>,
    // Third-party spender for `create_escrow_from` (issue #116); `None`
    // otherwise. Transparency only — confers no release or refund rights.
    pub spender: Option<Address>,
}

// Frozen V1 `EscrowData` layout (issue #37): every field set written by
// builds before `spender` was added (issue #116). Storage-only (not
// reachable from the interface), used solely by [`StoredEscrow::V1`] and the untagged-legacy
// decode path to upgrade older entries in memory.
#[contracttype]
#[derive(Clone)]
pub struct EscrowDataV1 {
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
}

// Identifies voluntary refunds started by the escrow's stored payee.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PayeeRefunded {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub payer: Address,
    #[topic]
    pub payee: Address,
    pub amount: i128,
}
// Maximum `fee_bps`: 1 000 basis points out of [`BASIS_POINTS`] 10 000
// = 10 %. A platform fee fixed at creation must be transparent but
// cannot be the arrangement itself — see docs/adr/0010.
pub const MAX_FEE_BPS: u32 = 1_000;
// Maximum direct recipients for one escrow release.
pub const MAX_PAYEES: u32 = 8;
// 10 000 basis points = 100 %.
pub(crate) const BASIS_POINTS: i128 = 10_000;
// One entry of a `create_escrows` batch. Mirrors the single-escrow
// creation parameters minus the batch-wide `payer`.
// Immutable funding configuration of a pooled escrow (issue #113,
// docs/adr/0011). Existence of this record under `DataKey::Pooled(id)` is
// what makes an escrow "pooled"; the aggregate funded amount lives in
// `EscrowData.amount` (one source of truth shared with `settle()`).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PooledData {
    // Total the contributors must reach for release to become possible.
    // Strictly positive, fixed at creation, never changed afterwards.
    pub funding_target: i128,
    // Unix seconds until which `contribute` is accepted. When it passes
    // with the target unmet, the round has failed: contributions are
    // frozen forever and every contributor may pull their exact recorded
    // amount back with `claim_refund` — the escrow can never be released.
    pub funding_deadline: u64,
    // Optional unix seconds after which contributors can pull their
    // contributions back with `claim_refund` even if the pool reached its
    // target, preventing a lost releaser key from locking funds forever (issue #288).
    pub release_deadline: Option<u64>,
}

// One payer's record on a pooled escrow (issue #113, docs/adr/0011).
// `amount` accumulates every accepted contribution from that payer;
// `refunded` is the claim-completion marker that makes a second payout
// impossible. Records are only ever written by `contribute` and
// `claim_refund`, each under the contributor's own authorization.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Contribution {
    pub amount: i128,
    pub refunded: bool,
}

// A recurring funding schedule (issue #115, ADR 0015): the payer
// records the terms once, then any keeper funds one period at a time
// with `fund_next`, each period becoming a normal escrow. The payer's
// SEP-41 allowance caps what can ever be pulled; cancelling stops
// future periods without touching escrows already created.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecurringSchedule {
    pub payer: Address,
    pub payee: Address,
    pub token: Address,
    // Amount pulled for each period.
    pub amount: i128,
    // Stored verbatim on every period escrow (same rule as
    // `EscrowData.condition_ref`: opaque, public on-chain forever).
    pub condition_ref: String,
    // Single releaser of every period escrow.
    pub releaser: Address,
    // Relative refund window, in seconds, applied to each period escrow
    // when it is funded: the period escrow's `refund_after` is the
    // ledger timestamp at funding plus this window. `None` means no
    // refund deadline. Relative on purpose: an absolute deadline stored
    // at creation would pass while periods remain, and every later
    // `fund_next` would fail the creation path's `refund_after <= now`
    // check, so the schedule could never complete.
    pub refund_after_seconds: Option<u64>,
    // Seconds between period due times.
    pub period_seconds: u64,
    // How many periods the schedule funds in total.
    pub total_periods: u32,
    // Periods already funded.
    pub periods_funded: u32,
    // Ledger timestamp the next period becomes due.
    pub next_due: u64,
    // Set by `cancel_schedule`; a cancelled schedule never funds again.
    pub cancelled: bool,
}

/// Options for `create_escrow_with_options` (issue #292).
#[contracttype]
#[derive(Clone)]
pub struct EscrowOptions {
    /// Settlers; `threshold` must authorize.
    pub releasers: Vec<Address>,
    /// Approvals required from `releasers`.
    pub threshold: u32,
    /// Refund deadline (unix seconds).
    pub refund_after: Option<u64>,
    /// Earliest release (unix seconds).
    pub release_not_before: Option<u64>,
    /// Call the payee release hook.
    pub notify_payee: bool,
    /// Require payee acceptance.
    pub requires_acceptance: bool,
    /// Refund destination; defaults to payer.
    pub refund_to: Option<Address>,
    /// Fee recipient; pair with `fee_bps`.
    pub fee_recipient: Option<Address>,
    /// Fee bps (at most `MAX_FEE_BPS`); pair with `fee_recipient`.
    pub fee_bps: Option<u32>,
}

// One entry of a `create_escrows` batch. Mirrors the single-escrow
// creation parameters minus the batch-wide `payer`.
#[contracttype]
#[derive(Clone)]
pub struct CreateItem {
    pub payee: Address,
    pub token: Address,
    pub amount: i128,
    pub condition_ref: String,
    pub releaser: Address,
    pub refund_after: Option<u64>,
}

// A stream vests linearly from `start` through `end`; an optional cliff
// delays availability until its timestamp.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VestingSchedule {
    pub start: u64,
    pub end: u64,
    pub cliff: Option<u64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VestingInfo {
    pub schedule: VestingSchedule,
    pub total_amount: i128,
    pub vested_amount: i128,
    pub withdrawn_amount: i128,
    pub claimable_amount: i128,
}

// One tranche of a contract-level milestone escrow (issue #21, docs/adr/0016).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneTranche {
    // Tranche payout amount in the token's smallest unit (strictly positive).
    pub amount: i128,
    // Whether this tranche has already been released to the payee.
    pub released: bool,
}

// Emitted when one tranche of a milestone escrow is released (issue #21, docs/adr/0016).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneReleased {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub index: u32,
    pub amount: i128,
    pub remaining: i128,
}

// Emitted after a streamed escrow pays its payee (issue #512).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub escrow_id: u64,
    #[topic]
    pub payee: Address,
    pub amount: i128,
    pub withdrawn_total: i128,
}

#[contracttype]
pub enum DataKey {
    Escrow(u64),
    NextId,
    Status(u64),
    AllowedTokens,
    // The one address allowed to `pause`/`unpause` — set once by
    // `__constructor`, never changeable afterwards (docs/adr/0011).
    PauseAdmin,
    // The emergency-pause flag. Absent/false = normal operation; only the
    // deposit entry points read it (docs/adr/0011).
    Paused,
    // Pooled escrows only (issue #113): immutable funding config.
    // Soroban encodes enum variants by name, so appending these two
    // variants does not disturb any existing storage entry.
    Pooled(u64),
    // Pooled escrows only (issue #113): one record per contributor.
    Contribution(u64, Address),
    // Issue #39: total outstanding liability for one token, i.e. the sum
    // of `amount` over every escrow in that token whose status is
    // `Funded`. Appended last, so existing entries keep their encoding.
    Liability(Address),
    // Streamed escrows only (issue #44): immutable vesting schedule.
    Vesting(u64),
    // Streamed escrows only (issue #44): total paid to the payee so far.
    Withdrawn(u64),
    // Streamed escrows only (issue #44): immutable original amount.
    TotalAmount(u64),
    // Optional creation idempotency index: one escrow id per `(payer,
    // condition_ref)` while the index entry remains live.
    UniqueRef(Address, String),
    // Issue #115: a recurring funding schedule (ADR 0015).
    RecurringSchedule(u64),
    // Issue #115: next schedule id counter.
    NextScheduleId,
    // Milestone escrows only (issue #21, docs/adr/0016): tranche schedule and
    // per-tranche release flags.
    Milestones(u64),
    // Issue #117: older deployments allowed to call `import_from`. Written at
    // most once; absent means no source is trusted.
    TrustedMigrationSources,
    // Issue #56: immutable deploy-time per-token escrow amount caps.
    // Appended so existing entries keep their encoding.
    TokenCaps,
}

// Emitted by `pause` (docs/adr/0011). Carries the custodian that flipped
// the flag so integrators and monitoring can react without polling.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paused {
    #[topic]
    pub admin: Address,
}

// Emitted by `unpause` (docs/adr/0011).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Unpaused {
    #[topic]
    pub admin: Address,
}
