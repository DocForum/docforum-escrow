---
"@docforum/escrow-sdk": minor
---

Add `--network <testnet|futurenet|local>` preset resolution to the `docforum-escrow` CLI, resolving RPC URL, network passphrase, and latest verified contract ID from the bundled deployment record (or `DOCFORUM_LOCAL_*` env vars for `local`), with explicit flag overrides and stderr reporting in text mode.
