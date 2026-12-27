Issue #615 (Phase E7): added a golden-snapshot loader and per-snapshot mapping
tests in `indexer/tests/mappings.test.ts` covering every committed
`golden_*_event.1.json` snapshot and the committed lifecycle action snapshots
(`created`, `released`, `refunded`), added an unsubscribed-topic check with an
explicit ignored-topic list (`paused`, `unpaused`, `payee_refunded`), and
included `contracts/escrow/test_snapshots/**` in the indexer CI job's change
detection.
