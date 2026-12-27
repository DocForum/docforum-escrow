---
file: ARCHITECTURE_ESSENTIALS.md
after: "management nonce. See [ADR 0005](docs/adr/0005-custom-releaser-account.md)."
---
The account reports its own semantic version with `version()` (issue #519),
taken from its crate version, and embeds the source revision and locked
Soroban SDK version as WASM `contractmeta` keys (`git_sha`,
`soroban_sdk_version`), the same way the escrow does.
