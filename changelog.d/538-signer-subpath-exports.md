Issue #538 (Phase E6): fixed the SDK `./signers/wallets-kit` and
`./signers/ledger` subpath exports, which pointed at `dist/signers/`
while the ESM build writes `dist/esm/signers/`, so the documented
imports failed from an installed package. The ESM smoke check now
imports both subpaths plus `./testing`, and a new `smoke:pack` step in
`npm run smoke` packs the SDK and imports every entrypoint from the
tarball in a scratch project. The signer subpaths are documented as
ESM-only, matching `./testing`; only the package root has a CommonJS
entry point.
