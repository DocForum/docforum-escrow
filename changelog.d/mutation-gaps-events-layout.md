Contract tests for the four mutants that survived the 2026-12-27 nightly
mutation run: the `ESCROW` snapshot after `transfer_payee` lists the unchanged
share, and decoding an older storage layout never overwrites a recorded
`spender`. No contract change.
