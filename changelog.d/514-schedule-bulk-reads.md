Issue #514 (Phase E5): added read-only `next_schedule_id()` and bounded
`get_schedules(ids)` entry points for recurring schedules, mirroring
`next_escrow_id()` and `get_escrows(ids)`. The new `MAX_GET_SCHEDULES = 24`
cap is measured by `contracts/escrow/tests/recurring.rs::max_get_schedules_fits_mainnet_limits`;
unknown ids return `None` and over-cap batches return `BatchTooLarge` before
any persistent read. Added the surface docs fragment, contract-change
fragment, updated `contract-spec.json`, regenerated the SDK bindings, and
classified both reads as non-deposit entry points in `tests/pause.rs`.
