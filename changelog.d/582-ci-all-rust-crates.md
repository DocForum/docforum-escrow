Issue #582 (Phase E7): extended `.github/workflows/ci.yml` so every Rust crate
in the repo (`contracts/escrow`, `contracts/releaser-account`,
`examples/payee-callback`, `crates/escrow-interface`, and
`contracts/examples/escrow-interface`) is tested, formatted (`cargo fmt --check`),
and linted (`cargo clippy --all-targets -- -D warnings`) on PRs, with each
crate's `target/` cached on its own `Cargo.lock`. Added behaviour-neutral
formatting and clippy fixes in the newly covered crates (`#[allow(clippy::too_many_arguments)]`
on the ABI-fixed `Escrow` trait in `crates/escrow-interface`, `needless_borrow`
cleanup in `examples/payee-callback/tests/payee_callback.rs`, `clone_on_copy`
fix in `contracts/releaser-account/tests/escrow_integration.rs`, and `rustfmt`
in `examples/payee-callback/src/lib.rs` and
`contracts/releaser-account/tests/management_digest.rs`). No contract logic
changed.
