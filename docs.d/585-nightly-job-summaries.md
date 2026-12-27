---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] **Job summaries for the nightly runs (issue #585)** — the testnet soak
  workflow writes a per-file passed/failed/skipped table, the failure
  classification and the contract id tested to `$GITHUB_STEP_SUMMARY` via
  `scripts/soak-summary.mjs`, and the mutation workflow's summary now carries
  total, caught, missed, timeout and unviable counts plus the new survivors
  versus the baseline. Both summaries are written on failed runs too.
