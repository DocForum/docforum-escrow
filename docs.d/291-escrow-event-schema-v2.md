---
file: ARCHITECTURE_ESSENTIALS.md
after: 'put sensitive data in it (threat model T9).'
---

Schema 2 (issue #291, `docs/adr/0016`) carries every `EscrowData` field:
`payees` is a list of `(payee, basis_points)` pairs, empty for the ordinary
single full share to `payee`, `attester` is `Option<BytesN<32>>` and `spender` (issue #116) is
`Option<Address>`. A new
field is appended as a new top-level slot or a trailing value of its group,
and decoders ignore values they do not know; a change an existing decoder
would misread bumps `EVENT_SCHEMA_VERSION`. Schema 1 was the unversioned flat
13-value tuple `(payer, payee, token, amount, condition_ref, releasers,
threshold, refund_after, notify_payee, requires_acceptance, accepted_at,
status, (fee_recipient, fee_bps))` (12 values before the fee); the indexer
and the SDK's `decodeEscrowSnapshot` accept both.
