---
"@docforum/escrow-react": patch
---

`useEscrow` now handles settled escrows whose full record has been reclaimed
(ADR 0013): when `getEscrow` rejects with `NotFoundError` or `NotFundedError`
for an id already in cache, the hook falls back to `getStatus`, returns the
last known snapshot with the terminal status, and stops polling. Unknown ids
that have never been seen still surface `NotFoundError`.
