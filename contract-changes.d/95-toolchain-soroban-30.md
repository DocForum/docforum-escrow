bump: patch
---
Issue #95: Soroban toolchain upgrade — `soroban-sdk` 27.0.6 → 30.1.0
(Protocol 30) across the escrow crate and every sibling crate, with lockfiles
regenerated and the pinned Stellar CLI bumped to 30.1.0. No entry point,
argument, error, event or storage-layout change is intended: the contract
interface snapshot is unchanged and the generated TypeScript bindings were
regenerated from the upgraded WASM. The compiled WASM differs, so a testnet
redeploy record is the required maintainer follow-up.
