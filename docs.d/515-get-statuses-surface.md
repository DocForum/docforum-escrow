---
file: ARCHITECTURE_ESSENTIALS.md
after: "get_escrows(ids: Vec<u64>) -> Vec<Option<EscrowData>>"
---
get_statuses(ids: Vec<u64>) -> Result<Vec<Option<EscrowStatus>>, Error> // IMPLEMENTED (issue #515) — read-only batch of get_status reading only DataKey::Status; distinguishes settled/reclaimed escrows from unknown ids (None); preserves input order with duplicates allowed; at most MAX_GET_STATUSES = 128 ids (BatchTooLarge before any read)
