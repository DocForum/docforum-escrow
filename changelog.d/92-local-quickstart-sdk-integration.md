Issue #92 (Phase E7): add the `SDK integration (local quickstart)` CI job. It
starts a cached, digest-pinned `stellar/quickstart` container, builds and
deploys the escrow contract, and runs the SDK live integration suite against
it. The suite is parameterised by network config via
`sdk/tests/integration-config.ts` (`SDK_INTEGRATION_NETWORK=local`), while
`npm run test:integration` remains testnet by default. Local run instructions
are in `CONTRIBUTING.md`.
