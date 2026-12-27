bump: minor
---
Issue #514 (Phase E5): added read-only `next_schedule_id()` and bounded
`get_schedules(ids)` entry points for recurring schedules, with
`MAX_GET_SCHEDULES` as the batch cap. Unknown schedule ids return `None`;
over-cap batches return `BatchTooLarge` before any persistent read. No
existing entry point, error code or storage layout changes.
