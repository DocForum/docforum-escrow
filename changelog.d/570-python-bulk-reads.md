Issue #570 (Phase E6): the Python SDK (`docforum-escrow` 0.5.0) adds
`next_escrow_id()` and `get_escrows(ids, *, with_status=False)`, mirroring
`MAX_GET_ESCROWS` (24) from `contracts/escrow/src/constants.rs`. `get_escrows`
validates ids upfront, deduplicates while preserving first-seen order, chunks
requests at 24 ids per simulation call, and optionally resolves `None` entries
with `get_status` when `with_status=True` (keeping unknown ids as `None`). No
contract change.
