bump: minor
---
Issue #291: the `ESCROW` lifecycle snapshot moves to schema 2 (ADR 0016). It leads with `EVENT_SCHEMA_VERSION` (2) and groups the fields in nested tuples, so it now carries every `EscrowData` field, including `refund_to`, `release_not_before`, the split `payees`, `attester` and the allowance `spender`, with four top-level slots free to grow. No entry-point, storage or error change. Event consumers must accept the new shape; the indexer, the TypeScript SDK and the Go SDK decode both schemas. `MAX_BATCH_SIZE` and `MAX_SETTLE_OPS` are unchanged (re-measured).
