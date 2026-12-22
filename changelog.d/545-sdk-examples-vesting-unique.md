Issue #545 (Phase E6): added runnable testnet examples
`sdk/examples/streamed-vesting.ts` (linear vesting stream with cliff,
`getVesting` polling, two `withdraw` calls, and a mid-stream `refund` split)
and `sdk/examples/retry-safe-create.ts` (idempotent `createEscrow({ unique: true })`
retry, `getUniqueEscrow` recovery, and `UniqueEscrowMismatchError` on mismatched
terms), updated `sdk/examples/README.md`, and pointed `sdk/examples/_shared.ts`
at the current testnet deployment (`CATAUZOJAA6C3G5CK3S3MWQB4OV4PX7GTXBREUNBWRKKKASZEIZV2B6Z`).
No contract or SDK surface changes.
