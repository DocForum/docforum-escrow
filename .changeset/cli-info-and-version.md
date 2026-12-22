---
"@docforum/escrow-sdk": minor
---

Issue #552 (Phase E6): `docforum-escrow info` prints the contract id, network passphrase, contract `version()`, the SDK's supported version range, the pause flag and admin, the token allowlist (or "any token") and the next escrow id, read-only with no signer and `--json` support. It warns when the contract version is outside the supported range and prints `unknown` for an older deployment with no `version()`. `docforum-escrow --version` prints the SDK package version and needs no `--contract-id`.
