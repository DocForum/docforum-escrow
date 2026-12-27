---
"@docforum/escrow-sdk": minor
---

Add optional `status` and `token` filters to `EscrowIndexerClient.listEscrows` (issue #596). Both pass through to the indexer's indexed `Escrow` fields. Additive only; no contract change.
