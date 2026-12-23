---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] One options-struct creation entry point for every opt-in combination
  (issue #292): `create_escrow_with_options(payer, payee, token, amount,
  condition_ref, opts: EscrowOptions)` routes through `create_escrow_inner`
  with the same pause, allowlist, fee, releaser-set and time checks. Legacy
  entry points are unchanged. Tests: `contracts/escrow/tests/create_with_options.rs`.
  **Not yet on testnet.**
