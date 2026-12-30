---
"@docforum/escrow-sdk": minor
---

Add `getTokenCaps()` (issue #56), returning the immutable deploy-time per-token escrow amount caps as `TokenCap[]` (`{ token, maxAmount }`). An absent token is uncapped; an empty list means no token is capped. Additive only; the generated bindings were regenerated from the contract WASM, whose constructor now takes the cap list as a third argument and whose deposit paths reject amounts over the cap with `TokenCapExceeded`.
