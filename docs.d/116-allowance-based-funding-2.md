---
file: ARCHITECTURE_ESSENTIALS.md
after: "create_escrow(payer, payee, token"
---
create_escrow_from(spender, payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps) -> escrow_id   // IMPLEMENTED (Phase E5, issue #116) — allowance-based funding via SEP-41 transfer_from; requires spender auth only, records spender in EscrowData for transparency (no post-creation rights; refunds still go to refund_to/payer)
