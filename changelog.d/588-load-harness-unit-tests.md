Issue #588 (Phase E7): added offline unit tests for the local load harness in
`scripts/load/tests/` (covering `LatencyRecorder`, `classifyFailure`,
`FailureCounter`, `phaseResult`, `renderMarkdown`, and `config.ts` /
`assertLocalRpc`), wired `npm test` using `node --import tsx --test`, and added
a path-filtered `load-harness` CI job in `.github/workflows/ci.yml` that runs
`npm ci`, `npm run typecheck`, and `npm test` when `scripts/load/**` changes.
