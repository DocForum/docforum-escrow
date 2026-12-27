Issue #592 (Phase E6): added a read-only `show` mode to the GitHub Action.
It reads the escrow with `getEscrow` (falling back to `getStatus` when a
settled record was reclaimed), needs no signer, and sets an `escrow` output
with the record as JSON (bigints as strings; `null` when reclaimed) plus
`status`. Every mode now writes a job summary with the mode, escrow id,
status and transaction hash (linked to the testnet explorer); `show` also
lists the parties, amount and deadlines. `condition-ref` stays out of the
summary unless the new `summary-condition-ref: true` input opts in. No
contract or SDK change.
