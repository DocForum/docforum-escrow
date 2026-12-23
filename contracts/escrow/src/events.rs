//! The `RefundDeadlineExtended` event and the versioned `ESCROW` lifecycle
//! snapshot payload.

use crate::*;

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefundDeadlineExtended {
    #[topic]
    pub escrow_id: u64,
    pub old_deadline: u64,
    pub new_deadline: u64,
}

/// Schema version carried by every [`EscrowStateEvent`] payload (ADR 0016).
///
/// It is a decoder's guard, not a field: a consumer that does not recognise
/// the version must refuse the payload rather than mis-read it. Adding a field
/// leaves it at `1` (a name-keyed map never shifts an existing field); it is
/// bumped only for an incompatible change to an existing field's meaning.
pub const ESCROW_STATE_SCHEMA_VERSION: u32 = 1;

/// The named payload of every lifecycle `ESCROW` event
/// (`created`/`released`/`refunded`/`cancelled`).
///
/// This replaced a positional tuple that had reached soroban-sdk's 13-value
/// maximum, so `refund_to`, `release_not_before`, `payees` and `attester` never
/// fitted and no future field could either (issue #291). A `#[contracttype]`
/// struct encodes as a Soroban map keyed by field name, so a consumer reads
/// fields by name and a new one can be appended without changing what an
/// existing key means. `schema_version` is the first key on purpose — see
/// [`ESCROW_STATE_SCHEMA_VERSION`]. The old positional shape is still accepted
/// by the indexer and SDK decoders.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowStateEvent {
    pub schema_version: u32,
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

impl EscrowStateEvent {
    /// Snapshots every stored field of `data` under the current schema version.
    pub(crate) fn from_data(data: &EscrowData) -> Self {
        Self {
            schema_version: ESCROW_STATE_SCHEMA_VERSION,
            payer: data.payer.clone(),
            payee: data.payee.clone(),
            token: data.token.clone(),
            amount: data.amount,
            condition_ref: data.condition_ref.clone(),
            status: data.status.clone(),
            releasers: data.releasers.clone(),
            threshold: data.threshold,
            refund_after: data.refund_after,
            payees: data.payees.clone(),
            notify_payee: data.notify_payee,
            requires_acceptance: data.requires_acceptance,
            accepted_at: data.accepted_at,
            refund_to: data.refund_to.clone(),
            release_not_before: data.release_not_before,
            fee_recipient: data.fee_recipient.clone(),
            fee_bps: data.fee_bps,
            attester: data.attester.clone(),
        }
    }
}
