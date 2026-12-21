Issue #596 (Phase E6): added `@index` directives to `Escrow.payer`, `Escrow.payee`,
`Escrow.status`, `Escrow.token` and `EscrowEvent.escrowId`, so the common
`listEscrows` filters and per-escrow event history use indexes instead of a
sequential scan. `EscrowEvent` gained `timestamp: Date!`, filled from the
SubQuery event's `ledgerClosedAt` with no RPC calls from the mapping.
`EscrowIndexerClient.listEscrows` now also accepts optional `status` and
`token` filters (SDK minor, additive). Indexer schema changes require a full
reindex; documented in `indexer/README.md`. No contract change.
