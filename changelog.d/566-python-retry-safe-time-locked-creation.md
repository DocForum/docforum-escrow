Issue #566 (Phase E6): added Python SDK routing for uniqueness-enabled and
time-locked escrow creation, plus the payer-scoped uniqueness lookup and
retry guidance. No contract changes; the contract error classes were already
available and are now exercised by the SDK retry flow tests.
