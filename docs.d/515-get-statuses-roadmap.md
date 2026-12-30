---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] Bounded batch status query (issue #515): read-only `get_statuses(ids)` reading only `DataKey::Status` so settled/reclaimed escrows (ADR 0013) can be distinguished from never-created ids (`None`) in bulk (cap `MAX_GET_STATUSES = 128`, `BatchTooLarge` before any persistent read, input order preserved with duplicates allowed). Tests: `contracts/escrow/tests/bulk_queries.rs`. **Not yet on testnet.**
