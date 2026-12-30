//! Limits and TTL constants.

/// Largest allowed releaser set for one escrow. Ten covers every
/// real-world multisig shape this primitive is meant to replace
/// (2-of-3, 3-of-5, ...) while keeping `create_escrow`'s validation,
/// `get_escrow`'s payload and the settlement path's auth checks cheap and
/// bounded. See docs/adr/0007.
pub const MAX_RELEASERS: u32 = 10;

/// Maximum `condition_ref` length in bytes (threat model T10, Phase E5).
pub const MAX_CONDITION_REF_LEN: u32 = 64;

/// Maximum number of items accepted by one `create_escrows` call. Callers
/// (including the SDK) must chunk larger inputs. Measured, not guessed: each
/// item emits a full escrow state event plus the token's transfer event, and
/// the per-transaction contract-events budget (16,384 bytes on Mainnet) is
/// the first limit a batch hits, at 24 items. 16 leaves about 30% headroom;
/// `tests/create_escrow.rs::max_create_batch_fits_mainnet_limits` re-measures
/// it on every `cargo test`. See docs/adr/0012.
pub const MAX_BATCH_SIZE: u32 = 16;

/// Maximum number of operations accepted by one `settle_many` call (issue
/// #29). Measured, not guessed: every settled op emits a full escrow state
/// event plus the token's transfer event, and the per-transaction
/// contract-events-plus-return-value budget (16,384 bytes on Mainnet) is
/// the first limit a batch hits. The bound keeps a worst-case batch under
/// that and every other Mainnet per-transaction limit with headroom;
/// `tests/settle_many.rs::max_batch_fits_mainnet_limits` re-measures it on
/// every `cargo test`. See docs/adr/0012.
pub const MAX_SETTLE_OPS: u32 = 12;

/// Schema version of the `ESCROW` snapshot payload, its first value. Bump
/// only for a change an existing decoder would misread (docs/adr/0017).
pub const EVENT_SCHEMA_VERSION: u32 = 2;

/// Maximum number of escrow records returned by one `get_escrows` call.
/// Measured against the read-only simulation budget with the full
/// `EscrowData` shape; callers should chunk larger dashboards queries.
pub const MAX_GET_ESCROWS: u32 = 24;

/// Maximum number of escrow statuses returned by one `get_statuses` call
/// (issue #515). Measured against the read-only simulation budget: 128
/// distinct `DataKey::Status` reads use 130 of Mainnet's 400 in-memory
/// footprint entries (32.5%, leaving 67.5% headroom), 6,247,738 CPU
/// instructions (1.56% of 400M), 1,686,785 memory bytes (4.0% of 40 MiB),
/// and a 3,596-byte XDR return value (21.9% of the 16,384-byte
/// events-plus-return limit, 0 event bytes).
/// `tests/bulk_queries.rs::get_statuses_cap_boundary_and_mainnet_limits`
/// re-measures it on every `cargo test`.
pub const MAX_GET_STATUSES: u32 = 128;

/// Maximum number of schedule records returned by one `get_schedules` call.
/// Measured: 24 maximum-shaped `RecurringSchedule` records serialize to 13,548
/// bytes, 82.7% of the 16,384-byte events-plus-return transaction limit
/// (17.3% headroom; 25 records would leave under 15%). The read-only call
/// emits no events, so the return value is the binding limit.
/// `tests/recurring.rs::max_get_schedules_fits_mainnet_limits` re-measures it
/// on every `cargo test`. Callers should chunk larger keeper discovery scans.
pub const MAX_GET_SCHEDULES: u32 = 24;

/// Maximum number of tranches in a contract-level milestone escrow
/// (issue #21, docs/adr/0016). Bounded to keep storage, iteration, and
/// creation costs predictable on Soroban.
pub const MAX_MILESTONES: u32 = 16;
/// Issue #39: a `Liability(token)` entry is re-extended whenever its
/// remaining TTL falls below this many ledgers (~30 days at 5 s/ledger)…
pub const LIABILITY_TTL_THRESHOLD: u32 = 518_400;
/// …to this many ledgers (~120 days), capped at the network's maximum
/// entry TTL. See docs/threat-model.md ("Solvency monitoring").
pub const LIABILITY_TTL_EXTEND_TO: u32 = 2_073_600;

/// Storage TTL parameters (threat model T6, Phase E4), expressed in
/// ledgers assuming an approximately five-second close time.
pub const INSTANCE_TTL_THRESHOLD: u32 = 120_960;
pub const INSTANCE_EXTEND_TO: u32 = 518_400;
pub const ESCROW_TTL_THRESHOLD: u32 = 518_400;
pub const ESCROW_EXTEND_TO: u32 = 3_110_400;
pub const ESCROW_GRACE_PERIOD_LEDGERS: u32 = 518_400;
pub const MAX_NETWORK_TTL_LEDGERS: u32 = 6_312_000;
pub const SETTLED_ESCROW_TTL_THRESHOLD: u32 = 120_960;
pub const SETTLED_ESCROW_EXTEND_TO: u32 = 518_400;

/// Most older deployments one deployment can trust for `import_from` (issue #117).
pub const MAX_MIGRATION_SOURCES: u32 = 10;
