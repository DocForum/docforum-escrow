# Contributing to docforum-escrow

A Rust/Soroban escrow contract + a thin TypeScript SDK. This repo is
deliberately generic — no healthcare domain logic, no dependency on the
other two repos in the `DocForum` org. This guide is for humans picking
up a scoped issue — if you're an AI coding agent, read `AGENTS.md'
instead.

## 1. Set up locally

The reproducible fast path is the devcontainer. Open the repo in VS Code or
Codespaces and choose "Reopen in Container", then run `make dev` from the
workspace root. It builds and tests the contract, deploys it to a local
quickstart, and runs the TypeScript SDK conformance suite against that
deployment. Rust 1.96.0 and `wasm32v1-none` come from `rust-toolchain.toml`,
Stellar CLI 30.1.0 and its checksums from `scripts/stellar-cli-version`, Node
22, Go 1.25 and Python 3.13 match CI in `.devcontainer/devcontainer.json`, and
quickstart is pinned to the same digest CI uses in
`.devcontainer/docker-compose.yml`. The devcontainer works on Apple Silicon
and x86 hosts and does not use `initializeCommand` or any other container
autorun step. `make dev-deploy` writes deployment addresses and disposable
secrets to the gitignored `.dev-env.local` file in the workspace root (never
printed by the targets).

Additional devcontainer targets reuse that `.dev-env.local` deployment:

- `make dev` — build, deploy locally, and run the TypeScript SDK conformance suite (fast path).
- `make dev-go-test` — map `.dev-env.local` to the Go SDK variables and run `go test -tags=integration ./...` in `sdk-go/`.
- `make dev-python-test` — install `sdk-python/` in `sdk-python/.venv`, map `.dev-env.local` (including the local Friendbot URL), and run `ESCROW_INTEGRATION=1 pytest -m integration`.
- `make dev-all` — build, deploy locally, and run the TypeScript, Go, and Python suites in sequence.

For a host-only setup, requires a Rust toolchain with the `wasm32v1-none` target.

```bash
git clone https://github.com/DocForum/docforum-escrow.git
cd docforum-escrow/contracts/escrow
cargo test

# Build the deployable contract
stellar contract build --locked
# → target/wasm32v1-none/release/docforum_escrow.wasm
```

The `stellar` CLI is needed to deploy to testnet yourself (see
`docs/testnet-deployments.md` for the existing deployment) and to
regenerate the SDK's generated bindings
(`scripts/check-generated-bindings.sh`). It is not required just to build
and test the contract; pin the version in `scripts/stellar-cli-version`
when you do need it.

The TypeScript SDK lives in `sdk/`. Install its dependencies and run its
checks with:

```bash
cd sdk
npm ci
npm run typecheck
npm run build
npm run test:offline   # offline: event fixtures + quorum input validation (same as `npm test`)
npm test               # offline suite (alias for test:offline)
npm run test:integration  # live testnet: funds accounts via Friendbot
npm run test:futurenet    # futurenet suite
```

`npm test` and `npm run test:offline` run the offline project only;
`tests/testnet-integration.test.ts` (run via `npm run test:integration`)
funds accounts through Friendbot and talks to the live testnet contract, and
`npm run test:futurenet` runs the futurenet project. CI runs offline checks
(`test:offline`, `test:runtime`, browser smoke) for the SDK, and runs the full
integration suite against a local Stellar quickstart in the
`SDK integration (local quickstart)` job (issue #92). Run
`npm run test:integration` locally when your change touches network calls;
against testnet it needs a deployment that actually has the methods you're
testing. To run the SDK conformance suite against a local quickstart, use
`make dev` from the repository root.

To run the same SDK integration suite locally against a quickstart (the same
flow as the CI job):

```bash
# 1. Start the pinned local quickstart (Soroban RPC on port 8000).
docker run --rm -d --name stellar -p 8000:8000 \
  -e NETWORK=local -e ENABLE_SOROBAN_RPC=true \
  stellar/quickstart@sha256:f71acf58972277966ca954ae24c8cec4c028b1dd7e0ee2d588d50e099e6ae14c

# 2. Build the WASM and deploy it with the pinned Stellar CLI and test token.
bash scripts/install-stellar-cli.sh   # Linux; adds ~/.local/bin/stellar
export PATH="$HOME/.local/bin:$PATH"
bash scripts/build-wasm.sh escrow
bash scripts/deploy-local-integration.sh > /tmp/escrow-local.env

# 3. Point the integration suite at the local deployment and run it.
export STELLAR_RPC_URL=http://localhost:8000/rpc
export STELLAR_NETWORK_PASSPHRASE='Standalone Network ; February 2017'
export FRIENDBOT_URL=http://localhost:8000/friendbot
export ESCROW_CONTRACT_ID="$(sed -n 's/^ESCROW_CONTRACT_ID=//p' /tmp/escrow-local.env)"
export ESCROW_TOKEN_ID="$(sed -n 's/^ESCROW_TOKEN_ID=//p' /tmp/escrow-local.env)"
export SDK_INTEGRATION_NETWORK=local
cd sdk
npm ci
npm run test:integration
```

The deploy script waits for RPC `getHealth`, funds the deployer and
contributor, deploys the native asset SAC and the escrow contract, and writes
the `STELLAR_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE`, `ESCROW_CONTRACT_ID`,
`ESCROW_TOKEN_ID` and `FRIENDBOT_URL` variables the suite reads. Stop the
container with `docker stop stellar`. Without `SDK_INTEGRATION_NETWORK=local`,
`npm run test:integration` still targets live testnet.

The SDK is published to npm as `@docforum/escrow-sdk` via an automated,
provenance-signed release workflow — see [Releasing the SDK](#releasing-the-sdk)
below. The GitHub Release tarball is still attached for existing consumers.

An HTML API reference is generated from the SDK's doc comments with
`npm run docs` in `sdk/` (TypeDoc, config in `sdk/typedoc.json`). It also acts
as a missing-doc lint: every exported symbol must have a doc comment, or the
command fails — so document new exports as you add them. CI builds the
reference on every PR and publishes it to GitHub Pages from `main`
(`.github/workflows/docs.yml`); enabling Pages is a one-time maintainer step,
documented in that workflow. Runnable examples live in `sdk/examples/`
(from `sdk/`: `npm run build && node examples/<flow>.ts`) and run against
testnet with runtime-generated, Friendbot-funded keys — never a committed
secret; CI type-checks them (`npm run typecheck:examples`) but does not run
them.

## 2. Find something to work on

Open issues are scoped, real, and tagged with a complexity/point value
(Trivial/100, Medium/150, High/200) in the issue body — see the
[issue list](https://github.com/DocForum/docforum-escrow/issues). Comment
on an issue to claim it before starting, and check it's still open.

ROADMAP.md shows the bigger picture: E1–E3 are done (E2/E4 verified live on
testnet), E4's independent security review is still open and blocking for any
mainnet use, and E5/E7 are the active contract-feature and
verification/release-engineering tracks.

## 3. Before you open a PR

### Checklist for new contract entry points

Adding a new contract function touches multiple places. Verify this checklist for contract PRs:

- [ ] **Contract module & implementation:** Put the new entry point in an area module under `contracts/escrow/src/` (e.g. `create.rs`, `release_refund.rs`), never in `lib.rs` (see [`AGENTS.md`](AGENTS.md)).
- [ ] **Pause gating:** If this is a deposit/funding path, verify `is_paused` and return `Error::Paused` (`docs/adr/0011`); update `DEPOSIT_ENTRYPOINTS` in `contracts/escrow/tests/pause.rs`. Outbound settlement paths must NOT be gated.
- [ ] **Solvency & liabilities:** If the entry point accepts or moves token funds, update contract liability tracking (`internal.rs`) and test against `solvency()` (`docs/threat-model.md`).
- [ ] **Events & snapshots:** Emit appropriate contract events (`events.rs`); update test snapshots (`contracts/escrow/test_snapshots/`) via `cargo test`.
- [ ] **Contract changes fragment:** Add a `contract-changes.d/<issue>-<slug>.md` fragment; provisional error codes use `<issue> * 100 + n` (see [`contract-changes.d/README.md`](contract-changes.d/README.md)).
- [ ] **Generated SDK bindings:** Run `./scripts/check-generated-bindings.sh` and regenerate `sdk/src/generated/contract-client.ts` if the public interface changed.
- [ ] **SDK wrapper & types:** Expose typed wrapper methods in `EscrowClient` (`sdk/src/index.ts`) and data types in topical modules (`sdk/src/escrow-types.ts`, etc.).
- [ ] **Contract surface documentation:** Add the new entry point signature to `ARCHITECTURE_ESSENTIALS.md` via a `docs.d/` fragment (see [`docs.d/README.md`](docs.d/README.md)).
- [ ] **Threat model:** Add or update threat rows in `docs/threat-model.md` via a `docs.d/` fragment if trust assumptions or attack surfaces change.

- Tests are required in the same PR as the logic, not a follow-up — see
  `AGENTS.md` hard rule 2. `release`/`refund` in particular need tests
  covering unauthorized-caller and double-release/refund attempts, not
  just the happy path — this is a funds-moving contract.
- If your change starts, completes, or blocks a roadmap-tracked item,
  tick or update that item's line in `ROADMAP.md` and add a changelog
  entry as a new file in `changelog.d/`, in the same PR. Don't append to
  the end of `ROADMAP.md`; that is what made every PR conflict. See
  `changelog.d/README.md`.
- Don't add new lines to `ROADMAP.md`, `ARCHITECTURE_ESSENTIALS.md`,
  `README.md` or `docs/threat-model.md`. Put new items, rows, paragraphs and
  sections in a fragment under `docs.d/` that names the doc and the heading
  (or line) they go under; a maintainer folds them in. Editing existing
  lines in place is fine. CI enforces this. See `docs.d/README.md`.
- If you change the contract (`contracts/escrow/src/`), add a fragment
  under `contract-changes.d/` with the bump level and a one-line summary.
  **Don't edit `CONTRACT_VERSION`**: a maintainer bumps it once per batch.
  New `Error` variants use a provisional code (your issue number × 100 + n);
  never renumber or remove an existing one. CI checks all three. See
  `contract-changes.d/README.md`.
- Changes to escrow lifecycle semantics must also update the TLA+
  specification under `spec/` and rerun TLC. That includes changes to
  settlement auth, status transitions, timeouts, payee acceptance,
  release/refund rules, or quorum behavior.
- Keep doc edits to your own lines: new lines go in `docs.d/`, and don't
  rewrite other people's paragraphs. See `AGENTS.md` → "Shared docs".
- Run `cargo test` and `bash scripts/build-wasm.sh`
  locally — this is exactly what CI checks.
- `cargo test` also rewrites `contracts/escrow/test_snapshots/`. Review that
  diff (it shows events, auth entries and storage writes) and **commit any
  intentional change** with your PR — CI fails if the committed snapshots no
  longer match a test run. See [Test snapshots](#test-snapshots) below.
- If you changed the contract's public surface, regenerate the SDK bindings and
  run `./scripts/check-generated-bindings.sh`. See
  [Generated SDK bindings](#generated-sdk-bindings).
- For SDK changes, run `npm run typecheck && npm run build` in `sdk/`,
  plus `npm run test:integration` when the change touches network calls.
- Any change to the SDK's public surface is a contract change and needs
  tests and a `changeset` entry (see [Releasing the SDK](#releasing-the-sdk)).
  Strict semver applies to the SDK.
- If your change touches a file listed as in scope in
  [`docs/audit/README.md`](docs/audit/README.md), say so in the PR so it can
  get a delta review instead of silently changing the reviewed surface.

## Test snapshots

The Soroban test environment writes one snapshot per test to
`contracts/escrow/test_snapshots/<test-name>.<n>.json` when the `Env` is
dropped, and those files are committed (issue #120). They make "this PR changed
which events are emitted" or "the storage layout moved" a visible diff instead
of something a reviewer has to infer from the code.

- Update them intentionally: run `cargo test`, inspect
  `git diff contracts/escrow/test_snapshots/`, and commit the change with an
  explanation in the PR. Never hand-edit a snapshot; regenerate by running the
  test.
- Never delete a snapshot to make CI pass. If a test stops producing a
  snapshot, that usually means it no longer touches storage/events — check why.
- Event capture caveat: the SDK clears the event buffer at the start of every
top-level contract invocation, so a snapshot only contains the events of the
test's **last** call. A test that ends with a read (`get_status`, a token
`balance` call, ...) therefore records no events. `tests/top_up.rs`'s
`top_up_emits_an_event` deliberately ends on the emitting call so the event
path stays visible in a diff.
- Snapshots must be deterministic: fresh keypairs come from the SDK's seeded
`Address::generate`, so a second `cargo test` must produce a byte-identical
snapshot. CI's snapshot step catches both drift and nondeterminism.
- CI also runs `node scripts/check-orphaned-snapshots.mjs` after the contract
  tests. It lists the tests from Cargo and compares their names with the
  `<test-name>.<n>.json` snapshot prefixes, so stale snapshots from renamed or
  deleted tests fail CI. Numbered files such as `.2.json` belong to the same
  test and are checked using the shared prefix.

## Generated SDK bindings

`sdk/src/generated/contract-client.ts` is machine-generated from the compiled
WASM and must never be hand-edited (issue #121). After any change to
the contract's public functions, types or doc comments
(`contracts/escrow/src/`):

```bash
# Uses the Stellar CLI version pinned in scripts/stellar-cli-version.
./scripts/check-generated-bindings.sh   # prints the regeneration command on drift
```

The `sdk-bindings` CI job rewrites nothing: it fails and tells you to
regenerate. Full steps live in `sdk/src/generated/README.md`. A regenerated
binding that changes the SDK's public surface is also a semver bump
(hard rule 3) and needs a changeset.

## SDK browser bundle-size budget

`sdk-node` CI enforces raw and gzipped byte budgets on the browser smoke
bundle (`sdk/bundle-budget.json`) for both the full bundle (`total`) and
the SDK's own code with `@stellar/stellar-sdk` externalized (`sdkOnly`).

To check locally after building the SDK:

```bash
cd sdk && npm run build && npm run check:bundle-budget
```

If an intentional feature or dependency change pushes the bundle past the
budget, raise the affected `gzipBytes` / `rawBytes` limits in
`sdk/bundle-budget.json` (keeping a small margin above the printed
actuals) and explain why the growth is needed in your PR description.

## 4. Opening the PR

- Branch off `main`.
- Reference the issue you're closing (`Closes #N`).
- State what changed, why, and which `ROADMAP.md` Item it maps to.
- CI (`cargo test` + wasm release build, plus SDK typecheck/build/test)
  must pass before merge — it runs automatically on your PR.

## Releasing the SDK

The SDK is released by pushing an `sdk-v*` tag (e.g. `sdk-v0.5.0`).
The release workflow (`.github/workflows/release-sdk.yml`) then

1. installs dependencies and runs `typecheck + build + test` for the SDK,
2. refuses to publish if the tag version does not match `sdk/package.json`,
3. publishes to npm with `provenance` via npm trusted publishing (OIDC — no
   long-lived token in secrets), and
4. attaches the `npm pack` tarball to the GitHub Release for existing consumers.

Version bumps and changelogs are managed with [changesets](https://github.com/changesets/changesets).
The tooling lives in the repository root: `package.json` is a minimal private
package that pins `@changesets/cli` and declares `sdk` as its only workspace
(that is how changesets finds `sdk/package.json`), and the config is
`.changeset/config.json` (`baseBranch: main`, SDK only). Nothing is published
from the root. Install it once, from the repository root:

```bash
npm ci
```

Add a changeset file with every SDK change, also from the repository root:

```bash
npx changeset add
```

Commit the generated `.changeset/*.md` file with your PR. Release managers
run, from the repository root:

```bash
npx changeset version   # bumps sdk/package.json and writes sdk/CHANGELOG.md
git tag sdk-v<version>  # then push the tag to trigger the release workflow
```

Don't commit the `changeset version` output as part of a feature PR — that is
the release manager's step. `packages/escrow-react` is versioned by hand (see
below); changesets cover the SDK only. CI runs
`npx --no-install changeset version` on every PR, so a pending changeset that
does not parse fails before merge. This only checks that the pending files
parse: it edits files in the throwaway CI checkout and does not require a
changeset for every PR.

The root `package-lock.json` also records the SDK's dependency set, because
`sdk/` is an npm workspace of the root. Run `npm install` in the repository
root in the same PR that changes `sdk/package.json` dependencies.

### One-time human setup (npm org)

Before the first automated release, a maintainer must do the following once:

1. Create (or join) the `docforum` npm org and ensure the `@docforum`
   scope is available.
2. Configure npm trusted publishing for the `@docforum/escrow-sdk` package,
   pointing at this repository and the release workflow file. Trusted
   publishing uses GitHub Actions OIDC (`id-token: write`) and requires no
   long-lived npm token.
3. If trusted publishing is not yet available for the org, fall back to
   a granular automation token stored as the `NPM_TOKEN` repository secret
   (bypass 2fa) and remove it once trusted publishing is enabled.
4. Enable branch protection so only maintainers can push `sdk-v*` tags.

The release process itself is documented in `docs/adr/0005` (npm publishing),
which supersedes ADR 0003 (tarball-only releases). Note: that ADR file is
referenced by `ROADMAP.md` Phase E6 but is not present in this tree.

## Releasing the React hooks package

`@docforum/escrow-react` (in `packages/escrow-react/`) is released by pushing
a `react-v*` tag (e.g. `react-v0.1.0`), mirroring the SDK's workflow.
`.github/workflows/release-react.yml` then

1. refuses to publish if the tag does not match
   `packages/escrow-react/package.json`'s `version`,
2. typechecks and tests the hooks against the lowest and highest **published**
   `@docforum/escrow-sdk` version that satisfies the package's
   `peerDependencies` range, so a peer range that promises more than the code
   delivers fails the release. The range comes from `package.json`, so
   narrowing it narrows the check. While no SDK version is published yet, the
   job falls back to the SDK in the checkout and warns instead of failing,
3. typechecks, builds and tests once more with the SDK built from this
   checkout, runs `npm publish --dry-run`, then publishes to npm with
   `provenance` via trusted publishing (OIDC — no long-lived token in
   secrets), and
4. attaches the `npm pack` tarball to the GitHub Release.

Bump the package version by hand in
`packages/escrow-react/package.json` (changesets cover the SDK only), in the
same PR as the change:

```bash
cd packages/escrow-react
npm version 0.2.0 --no-git-tag-version   # pick the semver bump
# commit and merge, then tag the merge commit on main
git tag react-v0.2.0 && git push origin react-v0.2.0
```

### One-time human setup (react trusted publisher)

Before the first automated release, a maintainer must configure npm trusted
publishing for `@docforum/escrow-react`, pointing at this repository and
`.github/workflows/release-react.yml`. This is the same one-time npm org step
as for the SDK; the workflow needs no `NPM_TOKEN`. Until it is done,
`react-v0.1.0` is not published to npm.

To check the workflow before a tag exists, run it manually
(`Actions → Release React hooks → Run workflow`): `workflow_dispatch` runs the
same typecheck, build, test and `npm publish --dry-run` steps and never
publishes.

## Security reports and the audit package

`docs/audit/` holds what an independent reviewer needs: the reviewed commit,
the files in and out of scope, and reproducible test and build results.
[`SECURITY.md`](SECURITY.md) is the reporting path; the threat model is
`docs/threat-model.md`.

What this means for contributors:

- **Report privately.** A suspected vulnerability goes through `SECURITY.md`,
  never a public issue or PR. Do not describe it in `docs/audit/`, in a test
  name, or in a commit message; reference the private advisory ID instead.
- **Respect the reviewed scope.** `docs/audit/README.md` names the commit
  under review and the in-scope files. A change to one of those files after
  the freeze needs a delta note in `docs/audit/` (a new `delta-<n>.md`), not
  an edit to the frozen documents.
- **Keep the threat model current.** If you change contract behaviour that
  the threat model covers, update `docs/threat-model.md` in the same PR.
  Planned-but-unimplemented features belong in its "planned" section, marked
  as such — do not describe them as current behaviour.

## Found a bug instead?

Use the [bug report template](.github/ISSUE_TEMPLATE/bug_report.md), not
a comment on an unrelated issue — keeps scope and Wave points honest.
