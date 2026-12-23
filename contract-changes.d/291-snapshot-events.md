bump: minor
---
Issue #291 (ADR 0016): the lifecycle `ESCROW` event payload is now a
`#[contracttype]` struct (`EscrowStateEvent`) encoded as a map keyed by field
name, instead of a positional tuple. It carries a leading `schema_version: u32`
plus every `EscrowData` field, including the ones the 13-value tuple could not
fit: `refund_to`, `release_not_before`, `payees` and `attester`. The event topic
`("ESCROW", action, escrow_id)` is unchanged and pre-#291 positional payloads
stay decodable. Because the payload is larger, the measured per-transaction
event budget lowers `MAX_SETTLE_OPS` `12 → 9` and `MAX_BATCH_SIZE` `16 → 9`.
