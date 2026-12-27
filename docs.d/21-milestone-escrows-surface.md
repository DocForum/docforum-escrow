---
file: ARCHITECTURE_ESSENTIALS.md
after: "get_unique_escrow(payer, condition_ref) -> Option<escrow_id>"
---
create_milestone_escrow(payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps, milestones: Vec<i128>) -> escrow_id // IMPLEMENTED (Phase E5, issue #21, ADR 0016) — fixed schedule of 1..=MAX_MILESTONES positive tranches summing to amount; one escrow id and one atomic deposit; blocked while paused
release_milestone(escrow_id, index, caller) -> result // IMPLEMENTED (Phase E5, issue #21, ADR 0016) — single releaser (threshold 1), Funded or PartiallyReleased; out-of-order releases allowed; transitions to PartiallyReleased until the final tranche settles Released; never gated by emergency pause
get_milestones(escrow_id) -> Vec<MilestoneTranche> // IMPLEMENTED (Phase E5, issue #21, ADR 0016) — read-only tranche schedule and release flags; stays readable after settlement; NotMilestone on non-milestone ids, NotFound on unknown ids
