The Python SDK now wraps the escrow's `rotate_releaser` and
`extend_refund_after` multi-party amendments. Both methods require the local
payer and releaser keypairs and sign the required Soroban authorization
 entries before submitting the transaction.
