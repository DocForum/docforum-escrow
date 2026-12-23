---
file: ARCHITECTURE_ESSENTIALS.md
section: Contract surface
---
create_escrow_with_options(payer, payee, token, amount, condition_ref, opts: EscrowOptions) -> escrow_id // IMPLEMENTED (issue #292) — additive entry point for any valid combination of releasers/threshold, refund_after, release_not_before, notify_payee, requires_acceptance, refund_to and the fee pair; routes through create_escrow_inner with the same checks and errors; supersedes the narrower option mixes of create_escrow, create_escrow_release_time, create_escrow_with_acceptance and create_escrow_with_releasers (legacy entry points stay unchanged)
