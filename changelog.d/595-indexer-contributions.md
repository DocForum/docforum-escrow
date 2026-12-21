Issue #595 (Phase E6): the indexer now keeps a `Contribution` entity per
contributor of a pooled escrow, keyed `<escrowId>-<contributor>`. `contrib`
adds that payer's delta (the event carries the delta, not the pool total) and
`claimed` marks the record `refunded`. The records sit under the same
ledger-ordering guard as the escrow, an exact replay of an event is a no-op via
the new `lastEventId` field, and the records for an escrow created before the
start ledger are still skipped. Indexer-only: no contract or SDK change, so the
generated bindings are unchanged. Consumers can list a pool's contributors and
a contributor can read their own record without calling `get_contribution` per
address.
