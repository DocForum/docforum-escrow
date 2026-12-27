Issue #537 (Phase E6): added `EscrowClient.nextEscrowId()` over the contract's
`next_escrow_id()` counter view, and `EscrowClient.getRecentEscrows(count,
{ before? })`, which walks ids downwards newest-first in chunked, bounded-
concurrency `getEscrows` batches and falls back to `getStatus` for settled ids
whose records were reclaimed (docs/adr/0013). Exported
`recentEscrowIds(nextId, count, before?)` for the paging boundaries, plus
`RECENT_ESCROWS_CHUNK_SIZE` and `RECENT_ESCROWS_MAX_CONCURRENCY`. The fake
testing client gained both methods and now reclaims settled records exactly as
the contract does, so the reclaimed-id fallback is covered offline. No contract
change, so the generated bindings are unchanged.
