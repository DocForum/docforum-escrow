---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] **SDK integration tests against a local Stellar quickstart in CI**
  (issue #92) — the `sdk-integration-local` job in `.github/workflows/ci.yml`
  caches the pinned `stellar/quickstart` image, waits for RPC `getHealth`,
  deploys the freshly built WASM with `scripts/deploy-local-integration.sh`,
  and runs the full `npm run test:integration` suite against it. The suite is
  parameterised by network config in `sdk/tests/integration-config.ts`
  (`SDK_INTEGRATION_NETWORK=local`); `npm run test:integration` still targets
  testnet by default. Local instructions are in `CONTRIBUTING.md`.
