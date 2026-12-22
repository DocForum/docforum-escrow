---
file: ARCHITECTURE_ESSENTIALS.md
section: Go client (issue #128)
---
Issue #573 adds `CreateStreamedEscrow`, `GetVesting` and `Withdraw`, wrapping
`create_streamed_escrow`, `get_vesting` and `withdraw` (ADR 0012). The Go
`VestingSchedule` and `VestingInfo` mirror the contract structs field for field,
amounts are `big.Int`, and the schedule is validated client-side with the
contract's `InvalidVestingSchedule` rule. Additive, so a minor SDK version bump.
