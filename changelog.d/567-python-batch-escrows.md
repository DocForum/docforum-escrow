Issue #567: the Python SDK now wraps the contract's batch entry points.
`create_escrows` sends up to 16 escrows per transaction and `settle_many` up to
12 operations, with a typed error per rejected operation. If a later chunk
fails, `BatchInterruptedError` carries the results already committed.
