bump: minor
---
Issue #515 (Phase E5): added read-only `get_statuses(ids)` batch status query
bounded by `MAX_GET_STATUSES = 128`. Reads only `DataKey::Status`, so settled
escrows whose full records were reclaimed (ADR 0013) keep returning their
terminal status while never-created ids return `None`. Results preserve input
order (duplicates allowed); over-cap calls return `BatchTooLarge` before any
persistent read. No existing entry point, error code, or storage layout
changes.
