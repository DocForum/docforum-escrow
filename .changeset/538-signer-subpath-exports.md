---
"@docforum/escrow-sdk": patch
---

Fix the `./signers/wallets-kit` and `./signers/ledger` subpath exports,
which pointed at `dist/signers/` while the ESM build writes
`dist/esm/signers/`, so both imports failed from an installed package.
The signer subpaths stay ESM-only, like `./testing`; only the package
root has a CommonJS entry point. The smoke checks now import both
subpaths and verify every entrypoint against the packed tarball.
