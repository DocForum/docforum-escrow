Issue #21 (Phase E5, ADR 0016): added contract-level milestone escrows
(`create_milestone_escrow`, `release_milestone`, `get_milestones`),
`EscrowStatus::PartiallyReleased`, `MilestoneTranche`, `MilestoneReleased`,
and provisional error codes `2100..2104`. Refunds on partially released
escrows return only the unreleased remainder to `refund_to`, and out-of-order
tranche releases are supported while enforcing each tranche pays out at most
once. Added `docs/adr/0016-milestone-escrows.md`, comprehensive tests in
`contracts/escrow/tests/milestones.rs`, updated `contract-spec.json`,
regenerated SDK bindings, and updated `EscrowStatus` in `@docforum/escrow-sdk`.
Closes #21.
