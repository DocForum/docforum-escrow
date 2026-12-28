Issue #56 (Phase E5): deploy-time per-token maximum escrow amount cap (ADR 0019).
`__constructor` gains `token_caps: Vec<TokenCap>`; every deposit path rejects
an escrow total over its token's cap with `TokenCapExceeded` (provisional
code 5600), `top_up` checks the resulting total, and `get_token_caps()` reads
the immutable configuration. SDK gains `getTokenCaps()` and regenerated
bindings; 9 tests in `contracts/escrow/tests/token_cap.rs`. Not yet on
testnet — needs a redeploy with the new constructor.
