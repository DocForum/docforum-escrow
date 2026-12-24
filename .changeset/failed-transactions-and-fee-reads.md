---
"@docforum/escrow-sdk": patch
---

`getEscrow` (on contracts that predate the newest `EscrowData` field) and `getEscrows` now return `feeRecipient` and `feeBps`; both were silently dropped. A transaction that fails on-chain now throws `TransactionFailedError` with its hash instead of `Cannot read properties of undefined (reading 'switch')`, and an on-chain batch that failed is no longer reported as successful.
