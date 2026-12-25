Issue #549 (Phase E7): made the documented changesets release step work. Added
`.changeset/config.json` (`baseBranch: main`, SDK only, public access) and a
minimal private root `package.json` that pins `@changesets/cli` 3.2.0 and lists
`sdk` as its only npm workspace, which is how changesets discovers
`sdk/package.json`. The root was chosen over `sdk/` so the 55 pending files stay
in the existing root `.changeset/` directory (moving them would have collided
with every open PR). `npx changeset version` now bumps `sdk/package.json` and
writes `sdk/CHANGELOG.md`; the version bump itself is still a maintainer step
and is not committed here. Added a CI job (`Changesets (pending files parse)`)
that runs `changeset status`, so a malformed pending changeset fails the PR, and
updated the Releasing section of `CONTRIBUTING.md` with the exact commands.
`packages/escrow-react` stays outside changesets (versioned by hand, as
documented). Note for later SDK dependency changes: the root
`package-lock.json` records the SDK's dependency set too, so refresh it in the
same PR.
