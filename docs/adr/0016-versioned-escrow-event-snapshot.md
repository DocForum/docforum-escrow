# ADR 0016: Versioned, growable `ESCROW` event snapshot

**Status:** Accepted for implementation in issue #291

## Context

Every lifecycle transition publishes the escrow's full state as one event,
topic `("ESCROW", action, escrow_id)`, so indexers never need a `get_escrow`
per escrow. The payload was a flat tuple that reached 13 values, the most a
Soroban event tuple takes, when the fee was added as one nested pair
(ADR 0010). Fields added after that never made it in: `refund_to`
(ADR 0009), `release_not_before` (ADR 0009, time-locked release), the split
`payees` (ADR 0014), the `attester` key and the allowance `spender`
(issue #116). A consumer could not tell where
a refund goes or when release opens from the event, and no future field
fitted at all. The layout also had no version, so a consumer could only
guess the shape from its length.

## Decision

Publish **schema 2**: a version number first, then the fields in small
nested groups.

```
(2,                                                   // EVENT_SCHEMA_VERSION
 (payer, payee, token, amount, condition_ref, status),
 (releasers, threshold),
 (refund_after, refund_to),
 (release_not_before, requires_acceptance, accepted_at, notify_payee),
 payees,                                             // Vec<(Address, u32 bps)>
 (fee_recipient, fee_bps),
 attester,                                           // Option<BytesN<32>>
 spender)                                            // Option<Address>
```

- **Every `EscrowData` field is recoverable** from the event.
- **Growth.** Nine of 13 top-level slots are used. A new field is appended
  as a new top-level slot or as a trailing value of the group it belongs to.
  Decoders accept and ignore trailing values, so neither needs a version
  bump. A change an existing decoder would misread (moving, removing or
  re-typing a value) bumps `EVENT_SCHEMA_VERSION`; decoders reject a version
  they do not know instead of guessing.
- **Payees are compact.** Shares are `(payee, basis_points)` pairs, not
  `PayeeShare` structs, because a struct encodes as a map with symbol keys.
  The ordinary single 10 000-bps share to `payee` is published as an empty
  list and decoders expand it back; a split escrow, or one whose `payee` no
  longer matches its share (after `transfer_payee`), lists every share.
- **Tuples over a map.** A `#[contracttype]` struct or map payload would be
  self-describing, but its symbol keys add roughly 20 bytes per field to
  every event and would push the measured batch sizes below.

## Old consumers

A schema-1 decoder cannot silently mis-read schema 2: the payload has 9
values instead of 12 or 13, and slot 0 is a `u32` where schema 1 had the
payer's `Address`. The repo's own indexer (`indexer/src/mappings/index.ts`)
and SDK (`decodeEscrowSnapshot`, the `snapshot` field of lifecycle events
from `getEvents`) and the Go SDK's event decoder accept both schemas, so history from older deployments
still decodes.

## Event-size budget

Measured with the existing tests (XDR of all events the call emitted, against
the 16,384-byte Mainnet events-plus-return limit, 85 % ceiling = 13,926):

| Batch | Schema 1 | Schema 2 | With return value |
| --- | --- | --- | --- |
| `create_escrows`, `MAX_BATCH_SIZE` = 16, 64-byte refs | 10,944 | 12,864 | 13,184 (80.5 %) |
| `settle_many`, `MAX_SETTLE_OPS` = 12, 64-byte refs | 8,112 | 9,552 | 9,808 (59.9 %) |

Both limits hold, so `MAX_BATCH_SIZE` and `MAX_SETTLE_OPS` are unchanged.
The create batch has the least headroom left; a future field that pushes it
past 85 % fails `max_create_batch_fits_mainnet_limits`, and the batch limit
must then drop with a behaviour-change note.

## Consequences

- The event payload is a public-surface change: indexers and other event
  consumers outside this repo must accept schema 2 (see the decoders above).
- No storage, entry-point or error change. `CONTRACT_VERSION` is bumped by
  the maintainer fold (`contract-changes.d/291-escrow-event-schema-v2.md`).
