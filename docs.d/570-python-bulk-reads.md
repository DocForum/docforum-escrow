---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Python SDK bulk reads (issue #570): `next_escrow_id()` and
  `get_escrows(ids, *, with_status=False)` in `sdk-python` 0.5.0, chunking at
  `MAX_GET_ESCROWS` (24) and optionally filling in terminal statuses via
  `get_status`. Offline unit tests and an opt-in mixed-set integration test; no
  contract change.
