bump: minor
---
Issue #292: add `EscrowOptions` and the additive `create_escrow_with_options`
entry point so any valid combination of releasers/threshold, `refund_after`,
`release_not_before`, `notify_payee`, `requires_acceptance`, `refund_to` and
the fee pair can be created through `create_escrow_inner` with the same checks
and errors. No existing function, error code or storage key changes.
