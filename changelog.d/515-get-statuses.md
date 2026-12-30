Issue #515 (Phase E5): added read-only `get_statuses(ids)` bounded by
`MAX_GET_STATUSES = 128` so callers can distinguish settled/reclaimed escrows
(ADR 0013) from never-created ids (`None`) in one simulation. Preserves input
order, allows duplicate ids, and returns `BatchTooLarge` before any persistent
read when over the cap. Added mixed-status, reclaimed, unknown, duplicate, and
cap-boundary tests in `contracts/escrow/tests/bulk_queries.rs`, profiled
`get_statuses` in `contracts/escrow/benches/resource_profile.rs` and updated
`benchmarks/baseline.json`, added the surface/roadmap/contract-change fragments,
updated `contract-spec.json`, regenerated `sdk/src/generated/contract-client.ts`,
and classified `get_statuses` as a non-deposit entry point in `tests/pause.rs`.
