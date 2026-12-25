Issue #591 (Phase E6): the GitHub Action now validates its inputs in
`parseInputs`, before any client is built or network call is made.
`contract-id` and `token` must be `C...` strkeys, `payee` and `releaser`
must be `G...` or `C...` strkeys (checked with `StrKey`), `payee` may not be
the escrow contract itself, `refund-after` must be a future Unix timestamp
by wall clock (the ledger still decides at submission), and `condition-ref`
may not exceed the SDK's `MAX_CONDITION_REF_LENGTH` UTF-8 bytes. Each error
names the input and never echoes its value, so a signer secret pasted into
the wrong field cannot reach the log. `status` and `show` still need only
`contract-id` and `escrow-id`. No contract or SDK change.
