Issue #516 (Phase E5): the releaser custom account now emits one
`ManagementEvent` after each successful signer, threshold or policy update.
The event identifies the action and includes the incremented management nonce;
failed management calls emit nothing, and signatures are never included.
