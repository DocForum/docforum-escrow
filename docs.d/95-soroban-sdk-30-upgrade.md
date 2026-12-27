---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] **Upgrade to the latest soroban-sdk and Stellar protocol (issue #95)** —
  `soroban-sdk` 27.0.6 → 30.1.0 (Protocol 30, "Bell") across every Rust crate,
  lockfiles regenerated, deprecated APIs migrated; the pinned Stellar CLI for
  bindings and deployment verification moved 28.1.0 → 30.1.0 with fresh release
  checksums; the Scout `soroban-version` exclusion was removed. TypeScript
  bindings regenerated from the upgraded WASM; interface snapshot unchanged; every
  WASM build now goes through `stellar contract build` (a plain `cargo build` keeps
  unreachable spec entries and exceeds the network size limit);
  resource baseline re-measured with the before/after comparison recorded in the
  PR. The compiled WASM differs, so the maintainer testnet redeploy record is
  the follow-up that re-arms `scripts/verify-deployment`.
