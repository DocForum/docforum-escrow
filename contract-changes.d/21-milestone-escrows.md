bump: minor
---
Issue #21 (Phase E5, ADR 0016): contract-level milestone escrows. Adds
`create_milestone_escrow`, `release_milestone`, and `get_milestones`, the
`MilestoneTranche` type, the `MilestoneReleased` event, the non-terminal
`EscrowStatus::PartiallyReleased` status, and provisional errors
`NotMilestone` (2100), `InvalidMilestoneSchedule` (2101),
`InvalidMilestoneIndex` (2102), `MilestoneAlreadyReleased` (2103), and
`MilestoneTopUpUnsupported` (2104). Existing single-tranche entry points and
`EscrowData` layout remain unchanged.
