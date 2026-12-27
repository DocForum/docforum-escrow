---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] Recurring schedule discovery reads (issue #514): read-only `next_schedule_id()` and bounded `get_schedules(ids)` (cap `MAX_GET_SCHEDULES = 24`, `BatchTooLarge` before any persistent read, `None` for unknown ids). Tests: `contracts/escrow/tests/recurring.rs`. **Not yet on testnet.**
