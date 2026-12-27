Issue #544 (Phase E6): added runnable testnet examples
`sdk/examples/pooled-escrow.ts` (pool creation, two-contributor funding,
`getPooledPhase`, release, plus failed-round `claimRefund` and
`closeFailedRound`) and `sdk/examples/recurring-schedule.ts` (exact
`totalPeriods × amount` allowance approval, `createSchedule`, two `fundNext`
calls gated by `getLedgerTime`, and `cancelSchedule`), updated
`sdk/examples/README.md`, and pointed `sdk/examples/_shared.ts` at the current
testnet deployment (`CATAUZOJAA6C3G5CK3S3MWQB4OV4PX7GTXBREUNBWRKKKASZEIZV2B6Z`).
No contract or SDK surface changes.
