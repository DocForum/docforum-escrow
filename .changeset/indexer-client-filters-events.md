---
"@docforum/escrow-sdk": minor
---

Issue #548 (Phase E6): `EscrowIndexerClient.listEscrows` accepts `status` as one status or a non-empty list (an `in` filter; filters combine with AND), and the new `listEscrowEvents(escrowId, { first, after })` returns an escrow's history from the indexer's `EscrowEvent` entity as `{ action, transactionHash, ledger }` pages ordered by ledger. The `listEscrows` return shape is unchanged; `EscrowEventPage` and `IndexedEscrowEvent` are new exported types.
