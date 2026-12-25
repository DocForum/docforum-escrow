Issue #549 (Phase E7): made the documented changesets release step work. Added
`.changeset/config.json` (`baseBranch: main`, SDK only, public access) and a
minimal private root `package.json` that pins `@changesets/cli` 3.2.0 and lists
`sdk` as its only npm workspace, which is how changesets discovers
`sdk/package.json`. The root was chosen over `sdk/` so the 55 pending files stay
in the existing root `.changeset/` directory (moving them would have collided
with every open PR). `npx changeset version` now bumps `sdk/package.json` and
writes `sdk/CHANGELOG.md`; the version bump itself is still a maintainer step
and is not committed here. Added a CI job (`Changesets (pending files parse)`)
that runs `npx --no-install changeset version`, so a malformed pending changeset
fails the PR without needing a local `main` branch or a changeset in every PR
that touches `sdk/`; it edits files only in the throwaway CI checkout. Also
updated the Releasing section of `CONTRIBUTING.md` with the exact commands.
`packages/escrow-react` stays outside changesets (versioned by hand, as
documented). Also fixed the release workflow's tag prefix: `release-sdk.yml`
triggered on `sdf-v*` and expected an `sdf-v<version>` tag, so no `sdk-v*` tag
(the name CONTRIBUTING.md, README.md and `scripts/compatibility-matrix.mjs`
use) ever started a release. That typo is fixed in the workflow and in
README.md's attestation paragraph, and `scripts/release-sdk-tag.test.mjs`
(plus a CI step) now fails if the workflow and the documented prefix drift
apart again. Note for later SDK dependency changes: the root
`package-lock.json` records the SDK's dependency set too, so refresh it in the
same PR. Because `sdk/` is a workspace member, any npm install (at the root or
in `sdk/`) hoists the SDK's dependencies to the root `node_modules`, so
`sdk/smoke/pack.mjs` now resolves `@stellar/stellar-sdk` by package name
instead of assuming `sdk/node_modules`; the hoisted layout broke the pack smoke
check otherwise.
