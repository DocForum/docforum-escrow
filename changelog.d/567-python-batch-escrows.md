Issue #567: added Python SDK on-chain `create_escrows` and `settle_many`
helpers. Creates chunk atomically at 16 items, settlement chunks at 12
operations, and maps per-operation settlement errors to typed SDK errors.
