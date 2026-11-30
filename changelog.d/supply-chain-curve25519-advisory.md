CI: the supply-chain jobs now pass after a newly published curve25519-dalek
advisory (RUSTSEC-2026-0620). `cargo update` drops the stale duplicate
curve25519-dalek 5.0.0 that was in `contracts/escrow/Cargo.lock`, leaving the
single 4.1.3 copy that `soroban-env-host` pulls through `ed25519-dalek` 2.2.0;
that copy cannot be fixed without an SDK upgrade, so it is ignored in
`deny.toml` and the cargo-audit command with a written reason and exit
condition in `docs/supply-chain.md`. The ignored backend (AVX-512) is never
compiled here and is not in the wasm guest graph. The skip-list entries for
the duplicates that are now single-version are removed. No contract or SDK
API change.
