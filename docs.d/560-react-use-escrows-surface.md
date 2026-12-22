---
file: ARCHITECTURE_ESSENTIALS.md
section: React hooks (issue #126)
---
- `useEscrows(ids, options)` batches reads through `client.getEscrows(ids)`
  (chunked at `MAX_ESCROWS_BATCH_SIZE = 200`), keys the cache on sorted unique
  ids while preserving input order in the returned `Map`, seeds
  `escrowKeys.detail` so co-mounted `useEscrow` hooks avoid duplicate polls,
  resolves reclaimed `undefined` entries via `getStatus`, and polls only while
  at least one escrow is non-terminal (issue #560).
