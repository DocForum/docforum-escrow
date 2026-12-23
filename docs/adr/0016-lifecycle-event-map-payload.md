# ADR 0016: Lifecycle event payload as a named map

**Status:** Accepted for implementation in issue #291

## Context

Every lifecycle `ESCROW` event (`created`/`released`/`refunded`/`cancelled`)
published the escrow's state as a positional tuple. That tuple had already
reached soroban-sdk's 13-value maximum, so `refund_to`,
`release_not_before`, `payees` and `attester` never fitted and no future
`EscrowData` field could either. An indexer reading the tuple also cannot
tell two fields apart without a fixed positional decoder, so any widening
breaks it. A snapshot that omits part of the record cannot be used to
reconstruct the escrow.

## Decision

Publish the payload as a `#[contracttype]` struct, `EscrowStateEvent`, which
soroban-sdk encodes as a **map keyed by field name**:

1. **Named fields, not positions.** A consumer reads `refund_to`,
   `release_not_before` etc. by name, so the full `EscrowData` record is
   recoverable from the event and a new field can be appended without moving
   an existing one.
2. **`schema_version` first.** The map's first key is
   `schema_version: u32`, currently `1`. It is a decoder's guard, not a data
   field: a consumer that does not recognise the version refuses the payload
   rather than mis-reading it. It is bumped only for an incompatible change to
   an existing field's meaning; adding a field leaves it at `1`.
3. **Topic unchanged.** `("ESCROW", action, escrow_id)` stays as it was, so
   existing indexers still select the event.
4. **The old shape stays decodable.** A pre-#291 positional payload (12 or 13
   values) is still accepted by the indexer and SDK decoders, which write the
   new fields only when the payload carries them.

Because the named payload is larger than the old tuple, the per-transaction
event budget (16,384 bytes, with a 15% headroom the measurement tests pin)
fits fewer escrows. `MAX_SETTLE_OPS` is lowered `12 → 9` and
`MAX_BATCH_SIZE` `16 → 9` accordingly (see ADR 0012 for the batch mechanism
and `contracts/escrow/tests/settle_many.rs` / `tests/create_escrow.rs` for the
measurement tests).

## Consequences

- The indexer's snapshot decoder dispatches on shape (map vs. legacy array)
  and persists `refundTo`, `releaseNotBefore` and `payees`.
- The TypeScript SDK forwards each lifecycle event's `data` unchanged, so it
  needs no decoder change; only its mirrored batch constants move (`9`/`9`).
- Lowering the batch limits is a visible behaviour change for integrators that
  submitted the largest batches; `createEscrows`/`settleMany` chunk
  automatically, so callers that go through the SDK just issue more
  transactions.
