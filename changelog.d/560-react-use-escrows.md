Issue #560 (Phase E6): added `useEscrows(ids, options)` to
`@docforum/escrow-react` (`0.1.0 → 0.2.0`). The hook fetches escrows in
batches through `client.getEscrows(ids)` (chunked at
`MAX_ESCROWS_BATCH_SIZE = 200` to match the SDK's Soroban RPC
`getLedgerEntries` per-call limit), normalizes `escrowKeys.batch` on sorted
unique ids while preserving each caller's input order in the returned
`Map<bigint, Escrow | undefined>`, seeds `escrowKeys.detail` and coordinates
with co-mounted `useEscrow` hooks so pages make one RPC call per interval,
resolves `undefined` reclaimed ids via `client.getStatus` (ADR 0013) into
`statuses`, stops polling once every escrow is terminal, and handles empty id
lists without RPC calls. Added `getEscrows` to `EscrowClientLike`, exported
`escrowKeys.batch`, `escrowKeys.batches`, `MAX_ESCROWS_BATCH_SIZE` and
`isNotFoundError`, and added React Testing Library coverage. No contract or
SDK change.
