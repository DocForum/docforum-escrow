Issue #580 (Phase E7): the Go SDK now fails CI when its hand-maintained
`contractErrorNames` map drifts from the contract's `Error` enum, and when
`MaxBatchSize` / `MaxSettleOps` drift from `MAX_BATCH_SIZE` / `MAX_SETTLE_OPS`
in `contracts/escrow/src/constants.rs`. The new tests in `sdk-go/errors_test.go`
read the contract's Rust sources (skipping with a clear message when they are
absent outside CI) and assert an exact code/name match in both directions.
`.github/workflows/sdk-go.yml` now also runs on changes to
`contracts/escrow/src/errors.rs`, `contracts/escrow/src/constants.rs` and
`contract-spec.json`. No contract or SDK surface change.
