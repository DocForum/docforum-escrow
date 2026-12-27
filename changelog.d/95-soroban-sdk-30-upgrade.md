Issue #95 (Phase E7): upgraded the Soroban toolchain to the latest stable
line. `soroban-sdk` moved from 27.0.6 to 30.1.0 (Protocol 30, "Bell") across
every Rust crate in the repository (escrow contract and its fuzz target,
releaser-account, the shared `escrow-interface` crate and both example crates),
with lockfiles regenerated; the pinned Stellar CLI used for bindings generation
and deployment verification moved from 28.1.0 to 30.1.0 with fresh release
checksums in `scripts/stellar-cli-version`; and the Scout `soroban-version`
exclusion was removed now that the SDK pin is current. The committed TypeScript
bindings were regenerated from the upgraded WASM with the new CLI. The Rust
1.96.0 toolchain pin already satisfies SDK 30's MSRV. Rust API deprecations
were resolved as part of the upgrade; `CONTRACT_VERSION` was left untouched
per the fold process. The compiled contract differs byte-for-byte, so the
maintainer testnet redeploy record (`scripts/deploy`) is the required
follow-up before the deployment verifier matches again; resource costs were
re-baselined. Against the previous baseline, settling one escrow costs about
10-12% more CPU and memory and `settle_many` 14.7% more CPU and 20.6% more
memory; most of that was already merged on SDK 27.
Contracts must now be built with `stellar contract build` (or
`scripts/build-wasm.sh`), not `cargo build`: the CLI removes spec entries that
are not reachable from the interface, and without that step the escrow WASM is
over the network size limit. `scripts/install-stellar-cli.sh` installs the
pinned CLI for every CI job, with checksum verification and download retries,
and the local quickstart image moved to its protocol 30 release.
