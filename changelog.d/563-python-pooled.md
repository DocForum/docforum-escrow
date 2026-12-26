Issue #563 (Phase E6): the Python SDK (0.5.0) now wraps pooled escrows:
`create_pooled_escrow` (routing to `create_pooled_release_deadline` when
`release_deadline` is set), `create_pooled_quorum_escrow`, `contribute`,
`claim_refund`, `close_failed_round`, `get_pooled` and `get_contribution`.
Added `PooledData` and `Contribution` dataclasses, client-side checks for a
positive target, positive funding deadline and release deadline after funding
deadline, offline fake-server tests, and successful/failed pooled-round
integration tests. `get_contribution` returns `None` for an address that never
contributed. No contract change.
