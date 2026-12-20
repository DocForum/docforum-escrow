---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Recent-escrow discovery without an indexer (issue #537):
  `nextEscrowId()` wraps the contract's `next_escrow_id()` counter (`0n` means
  no escrows; `n` means ids `[0, n)` all exist), and
  `getRecentEscrows(count, { before? })` walks ids downwards newest-first in
  chunked `getEscrows` batches with bounded concurrency (200 ids per chunk,
  at most 8 chunks in flight), returning `{ id, escrow, status }` entries where
  reclaimed settled records fall back to `getStatus`. Offline tests cover the
  paging boundaries, reclaimed ids, `count` beyond the escrows that exist, and
  the in-flight cap; the fake client models settlement reclamation to match.
