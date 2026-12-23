Issue #515 (Phase E5): added `get_statuses(ids)` to the escrow contract, a
bounded batch read of the lightweight `Status` entry that tells "never created"
(apart from each terminal status). `None` is returned for ids that were never
created; created ids return their status even after settlement. Results are in
input order and duplicate ids are answered twice. Bounded by
`MAX_GET_STATUSES` (100), measured against the read-only simulation budget.
Also added a `get_statuses` baseline entry to `resource_profile.rs`.
