The Python SDK now exposes the contract's `create_escrows` and `settle_many`
entry points. `create_escrows` uses atomic 16-item chunks; `settle_many` uses
best-effort 12-operation chunks and preserves typed per-operation failures.
