//! Versioned storage layout for `EscrowData` (issue #37).
//!
//! Every `DataKey::Escrow(id)` entry this build writes is a
//! [`StoredEscrow`]: an enum whose variant name is the layout version and
//! whose payload is the record in that version's field set. Soroban encodes
//! a tuple enum variant as `[Symbol("V1"), payload]`, so the version tag is
//! part of the stored value and a reader can tell layouts apart without
//! guessing from the field set.
//!
//! Migration is lazy and per entry:
//!
//! - [`EscrowContract::read_escrow`] decodes **every known version** and
//!   upgrades it in memory to the latest layout (`EscrowData`). Reads never
//!   write, so read-only calls (`get_escrow`, `get_escrows`) stay read-only
//!   and cost no rent.
//! - [`EscrowContract::write_escrow`] always writes the **latest** version,
//!   so an old entry is rewritten in the new layout on its next state change
//!   (`top_up`, `accept`, `rotate_releaser`, …). Settlement of a non-pooled
//!   escrow removes the record (docs/adr/0013), so an old entry can also
//!   finish its whole life without ever being rewritten.
//!
//! Known versions:
//!
//! | Stored form                     | Written by              | Read as               |
//! |---------------------------------|-------------------------|-----------------------|
//! | untagged map without `attester` | before issue #42 (#389) | V1, `attester: None`  |
//! | untagged map with `attester`    | issue #42 until #37     | V1                    |
//! | `StoredEscrow::V1(EscrowDataV1)`| issue #37 until #116    | V1, `spender: None`   |
//! | `StoredEscrow::V2(EscrowData)`  | current                 | V2                    |
//!
//! Entries written before this module existed are bare `EscrowData` maps,
//! in one of two field sets: builds before attestation-based release
//! (issue #42) wrote no `attester` key, later builds write the full V1
//! field set. A legacy map is told apart by whether it carries the
//! `attester` key; one without it gets `attester: None` added in memory
//! before it is decoded as V1, which is exactly how such an escrow always
//! behaved (no attestation path, releasers only). A future layout change
//! must keep accepting both untagged forms (freeze V1 as the rule below
//! says and keep this key check on the legacy branch). A map and a
//! vector are different host object types, so telling the untagged form
//! from a tagged one is a type-tag check, never a trial decode that could
//! trap on a mismatched field set.
//!
//! Adding a field (the rule, also in `ARCHITECTURE_ESSENTIALS.md`):
//!
//! 1. Never change the field set of a version a released build has written.
//!    Copy today's `EscrowData` into a frozen `EscrowDataV1` struct (same
//!    field names and types; the Rust type name is not part of the encoding)
//!    and point `StoredEscrow::V1` and the untagged-legacy branch at it.
//! 2. Add the field to `EscrowData`, append `V2(EscrowData)` to
//!    `StoredEscrow`, and bump [`ESCROW_LAYOUT_VERSION`].
//! 3. In [`EscrowContract::decode_escrow`], fill the new field for every
//!    older version with the value that reproduces the old behaviour exactly
//!    (usually `None` / `false`).
//! 4. Add a test that stores a V1 entry directly and settles it by release
//!    **and** by refund (`tests/storage_layout.rs`).
//!
//! Never remove, rename or reorder a variant; never reuse a variant name.

use crate::*;
use soroban_sdk::{symbol_short, BytesN, IntoVal, TryFromVal, Val};

/// Layout version every write produces. Bump it together with a new
/// `StoredEscrow` variant; see the module docs.
pub const ESCROW_LAYOUT_VERSION: u32 = 2;

/// The value stored under `DataKey::Escrow(id)`. Storage-only: it is not
/// reachable from the contract's public boundary, so under soroban-sdk 30's
/// reachability-based spec export it does not appear in the contract spec
/// or the generated SDK bindings.
#[contracttype]
#[derive(Clone)]
pub enum StoredEscrow {
    /// The first tagged layout: the `EscrowData` field set of the last
    /// untagged builds (split payouts, protocol fee, release time,
    /// `refund_to`, acceptance, attester — before `spender`).
    V1(EscrowDataV1),
    /// Adds `spender: Option<Address>` for allowance-based funding
    /// (issue #116).
    V2(EscrowData),
}

impl EscrowContract {
    /// Reads `DataKey::Escrow(id)` in any known layout and returns it as the
    /// latest `EscrowData`. `None` when no record exists. An entry that is
    /// neither a known tagged version nor the untagged legacy form traps,
    /// exactly as a typed `get` of a mismatched value always has.
    pub(crate) fn read_escrow(env: &Env, escrow_id: u64) -> Option<EscrowData> {
        let raw: Val = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))?;
        Some(Self::decode_escrow(env, raw))
    }

    /// Version dispatch for one stored value (see the module docs).
    ///
    /// Decodes V1 (both untagged legacy maps and tagged `[Symbol("V1"), map]`)
    /// by patching missing fields into the raw Soroban `Map` before decoding
    /// `EscrowData` once, rather than monomorphizing a second 18-field
    /// `EscrowDataV1` deserializer in the contract WASM.
    pub(crate) fn decode_escrow(env: &Env, raw: Val) -> EscrowData {
        if let Ok(mut map) = soroban_sdk::Map::<Val, Val>::try_from_val(env, &raw) {
            // Untagged legacy entry written before issue #37. Builds from
            // issue #42 on wrote the full V1 field set; earlier builds wrote
            // it without `attester`, which reads as `attester: None` (no
            // attestation path, exactly how those escrows behaved).
            let attester: Val = symbol_short!("attester").into_val(env);
            if !map.contains_key(attester) {
                map.set(attester, None::<BytesN<32>>.into_val(env));
            }
            let spender: Val = symbol_short!("spender").into_val(env);
            if !map.contains_key(spender) {
                map.set(spender, None::<Address>.into_val(env));
            }
            return EscrowData::try_from_val(env, &map.to_val())
                .unwrap_or_else(|_| panic!("unreadable legacy EscrowData entry"));
        }
        let vec = soroban_sdk::Vec::<Val>::try_from_val(env, &raw)
            .unwrap_or_else(|_| panic!("unknown EscrowData layout version"));
        assert!(vec.len() == 2, "unknown EscrowData layout version");
        let tag = soroban_sdk::Symbol::try_from_val(env, &vec.get_unchecked(0))
            .unwrap_or_else(|_| panic!("unknown EscrowData layout version"));
        let payload = vec.get_unchecked(1);
        if tag == symbol_short!("V2") {
            return EscrowData::try_from_val(env, &payload)
                .unwrap_or_else(|_| panic!("unreadable V2 EscrowData entry"));
        }
        if tag == symbol_short!("V1") {
            let mut map = soroban_sdk::Map::<Val, Val>::try_from_val(env, &payload)
                .unwrap_or_else(|_| panic!("unreadable V1 EscrowData entry"));
            let spender: Val = symbol_short!("spender").into_val(env);
            if !map.contains_key(spender) {
                map.set(spender, None::<Address>.into_val(env));
            }
            return EscrowData::try_from_val(env, &map.to_val())
                .unwrap_or_else(|_| panic!("unreadable V1 EscrowData entry"));
        }
        panic!("unknown EscrowData layout version")
    }

    /// Writes `data` under `DataKey::Escrow(id)` in the latest layout
    /// (`[Symbol("V2"), data]`, wire-identical to `StoredEscrow::V2(data)`).
    /// Every state change goes through here, which is what migrates an old
    /// entry on its next write. TTL handling stays with the callers.
    pub(crate) fn write_escrow(env: &Env, escrow_id: u64, data: &EscrowData) {
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &(symbol_short!("V2"), data));
    }
}
