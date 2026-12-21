Issue #551 (Phase E6): added `accept`, `cancel` and `top-up` to the operator CLI
(`docforum-escrow`), with the same signer sources, confirmation and `--dry-run`
handling as `release`/`refund`, and clear messages for `AlreadyAccepted`,
`AcceptanceNotConfigured`, `NotFunded` and `Paused`. No contract change, so the
generated bindings are unchanged.
