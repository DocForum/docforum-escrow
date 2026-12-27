---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Indexed escrow filters and event timestamps (issue #596): `Escrow.payer`,
  `payee`, `status`, `token` and `EscrowEvent.escrowId` carry `@index`, and
  `EscrowEvent.timestamp` records the ledger close time from SubQuery's
  `ledgerClosedAt`. `EscrowIndexerClient.listEscrows` accepts optional
  `status` and `token` filters (SDK minor, additive). A schema change requires
  a reindex, documented in `indexer/README.md`. No contract change.
