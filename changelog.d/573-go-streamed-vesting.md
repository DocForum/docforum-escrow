Issue #573 (Phase E6): the Go SDK gained streamed vesting escrows:
`CreateStreamedEscrow` (with `VestingSchedule{Start, End, Cliff *uint64}`),
`GetVesting` (returning `VestingInfo`) and `Withdraw` (returning
`WithdrawResult`). `VestingSchedule` is encoded and `VestingInfo` decoded in
`scval.go`, amounts stay `*big.Int`, and `VestingSchedule.Validate` mirrors the
contract's `InvalidVestingSchedule` check before any network call. No contract
change; additive Go API, so the next `sdk-go` tag is a minor bump
(`sdk-go/VERSIONING.md`).
