---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] **Contract-level milestone escrows** (issue #21, `docs/adr/0016-milestone-escrows.md`): `create_milestone_escrow`, `release_milestone`, and `get_milestones` with `EscrowStatus::PartiallyReleased` and `MilestoneReleased` events. Fixed positive schedule (1..=`MAX_MILESTONES` tranches summing to `amount`), out-of-order releases allowed, refunds (including `refund_after` timeout) return only the unreleased remainder to `refund_to`. Tests: `contracts/escrow/tests/milestones.rs`. **Not yet on testnet.**
