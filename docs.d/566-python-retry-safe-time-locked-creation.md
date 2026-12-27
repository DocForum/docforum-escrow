---
file: ARCHITECTURE_ESSENTIALS.md
section: Stack
---
- **Python SDK**: `sdk-python/` provides the synchronous Soroban client. Its
  `create_escrow` wrapper routes `unique_ref=True` to
  `create_escrow_with_uniqueness` and `release_not_before` to
  `create_escrow_release_time`; the options are mutually exclusive.
  `get_unique_escrow(payer, condition_ref)` reads the payer-scoped idempotency
  index, which survives settlement for its storage TTL. The SDK is testnet/local
  only, like the TypeScript client.
