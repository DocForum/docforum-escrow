Issue #593 (Phase E6): the indexer now subscribes to the `settled` and
`refund_deadline_extended` topics. A `settled` event marks the indexed escrow
`Released` and records the paid split as nullable `payeeAmount`/`payerAmount`
fields on both the `Escrow` record and its `EscrowEvent` history row (schema
additive; existing consumers see two new nullable fields); a
`refund_deadline_extended` event updates `refundAfter` to the event's
`new_deadline`, so deadline countdowns served from the index stop reporting the
stale value. Both mappings run through the existing ledger-ordering guard, so a
replayed older `settled` event cannot reopen or overwrite newer state. Mapping
tests use payloads shaped exactly as the contract publishes them. No contract or
SDK change, so the generated contract bindings and SDK surface are unchanged.
