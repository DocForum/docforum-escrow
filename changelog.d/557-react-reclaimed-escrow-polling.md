Issue #557 (Phase E6): `useEscrow` in `@docforum/escrow-react` now falls back
to `getStatus` when `getEscrow` rejects with `NotFoundError` / `NotFundedError`
for a previously seen escrow whose full record was reclaimed after settlement
(ADR 0013), returning the last snapshot with the terminal status and stopping
polling. Unknown ids still surface `NotFoundError`. No contract or SDK surface
change.
