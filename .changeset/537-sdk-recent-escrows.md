---
"@docforum/escrow-sdk": minor
---

Add `EscrowClient.nextEscrowId()` (issue #537), wrapping the contract's
`next_escrow_id()` counter view: `0n` means no escrow exists and `n` means ids
`[0, n)` were all assigned. Add `EscrowClient.getRecentEscrows(count, { before? })`
to walk ids downwards newest-first through the batched `getEscrows` read path in
chunks of 200 ids with bounded concurrency, returning `{ id, escrow, status }`
entries where a settled escrow whose record was reclaimed contributes
`escrow: undefined` plus its terminal `getStatus` fallback. Also export
`recentEscrowIds(nextId, count, before?)`, `RECENT_ESCROWS_CHUNK_SIZE` and
`RECENT_ESCROWS_MAX_CONCURRENCY`, and extend `FakeEscrowClient` with both
methods plus contract-faithful record reclamation on settlement. Additive; no
contract change, so the generated bindings are unchanged.
