---
"@docforum/escrow-sdk": patch
---

`getEscrow` now throws a typed `NotFundedError` for a settled escrow whose
record has been reclaimed, instead of an untyped `Error` with an empty
message. Lifecycle calls (`accept`, `cancel`, `topUp`, `transferPayee`, …)
report it as their own `NotFunded` precondition error, as the contract would.
