---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] `escrow-react` batch query hook (issue #560): `useEscrows(ids, options)`
  fetches escrows in batches via `client.getEscrows(ids)` (chunked at
  `MAX_ESCROWS_BATCH_SIZE = 200`), uses an order-independent sorted cache key
  (`escrowKeys.batch`) while returning a `Map<bigint, Escrow | undefined>` in
  input order, seeds `escrowKeys.detail` so co-mounted `useEscrow` hooks do
  not issue duplicate RPC calls per interval, resolves reclaimed `undefined`
  ids via `getStatus` (ADR 0013), and stops polling once every escrow is
  terminal. `@docforum/escrow-react` `0.1.0 → 0.2.0`.
