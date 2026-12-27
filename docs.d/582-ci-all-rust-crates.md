---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] CI coverage for all Rust crates (issue #582): extended `.github/workflows/ci.yml`
  to test `crates/escrow-interface` and `contracts/examples/escrow-interface`,
  run `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`
  across all five Rust crates, and cache each crate's `target/` keyed on its
  own `Cargo.lock`.
