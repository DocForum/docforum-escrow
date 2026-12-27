---
file: docs/threat-model.md
section: T5 — Malicious or non-standard `token` · **Medium**
---
- **Explicit shortfall at payout (issue #38):** before moving funds, every
  payout checks that the contract still holds the amount and returns
  `PoolInsufficient` if not. The escrow stays `Funded`. This reports a drained
  pool; it does not prevent one. Recommended response: alert on the error,
  compare `solvency(token)` with recorded escrows, stop creating escrows in
  that token, and restore the missing balance with a transfer to the contract
  before retrying.
