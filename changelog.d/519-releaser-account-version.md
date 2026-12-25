Issue #519 (Phase E5): the optional M-of-N releaser account
(`contracts/releaser-account/`) now exposes `version()`, returning its crate
version (`docforum-releaser-account` 0.2.0), and embeds the same WASM
`contractmeta` keys the escrow does (`git_sha`, `soroban_sdk_version`) from a
new `contracts/releaser-account/build.rs`. The embedded revision comes from
`DOCFORUM_GIT_SHA`/`GITHUB_SHA` (or `unknown`), so
`scripts/check-wasm-reproducibility.sh releaser-account` stays independent of
the checkout path. `scripts/deploy-releaser-account` now reads `version()`
back, refuses anything that is not a semantic version, and records it as
`contractVersion` in `releaser-account-deployments.json`; existing records
gain no field. Escrow and SDK code are unchanged, so no generated bindings
are required.
