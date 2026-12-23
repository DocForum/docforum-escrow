Issue #546 (Phase E6): extended `sdk/scripts/check-contract-errors.mjs` to
generate the full contract error table (all contract error codes, SDK classes,
meanings from Rust doc comments, and retry guidance) between markers in
`docs/sdk-errors.md`, and fail `--check` in CI whenever the doc table drifts.
