---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Go SDK streamed vesting escrows (issue #573): `CreateStreamedEscrow`,
  `GetVesting` and `Withdraw`, with `VestingSchedule`, `VestingInfo` and
  `WithdrawResult` types, `*big.Int` amounts and client-side schedule
  validation matching `InvalidVestingSchedule`. Offline encoding, decoding and
  fake-RPC tests, an opt-in integration test (create, withdraw twice, refund),
  and a section in `sdk-go/README.md`.
