---
"@docforum/escrow-sdk": minor
---

Add `--format text|json|prometheus` (keeping `--json` as an alias for `json`) to `docforum-escrow check-solvency` and export `formatSolvencyPrometheus` from `@docforum/escrow-sdk`, emitting Prometheus text exposition metrics (`docforum_escrow_token_balance`, `docforum_escrow_token_liabilities`, `docforum_escrow_token_shortfall`, `docforum_escrow_solvent`, and `docforum_escrow_check_timestamp_seconds`) in exact base units while preserving exit-code behaviour on shortfalls (issue #556).

Additive only. No contract change.
