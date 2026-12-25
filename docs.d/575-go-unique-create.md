---
file: ARCHITECTURE_ESSENTIALS.md
after: "bindings, published as `@docforum/escrow-sdk` on npm."
---
- **Go SDK**: `sdk-go/` mirrors the contract creation/read surface; `CreateEscrowParams.UniqueRef` opts into retry-safe `(payer, condition_ref)` creation and `GetUniqueEscrow` recovers the indexed escrow id.
