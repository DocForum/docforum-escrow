---
file: ARCHITECTURE_ESSENTIALS.md
after: "get_escrows(ids: Vec<u64>) -> Vec<Option<EscrowData>> // IMPLEMENTED (issue #293) — read-only batch of get_escrow; None for unknown ids and settled ids whose record was reclaimed (ADR 0013); at most MAX_GET_ESCROWS = 24 ids (BatchTooLarge)"
---
get_statuses(ids: Vec<u64>) -> Vec<Option<EscrowStatus>> // IMPLEMENTED (issue #515) — read-only batch of get_status; None for ids that were never created; created ids return their status even after settlement (ADR 0013); results in input order, duplicate ids answered twice; at most MAX_GET_STATUSES = 100 ids (BatchTooLarge)
