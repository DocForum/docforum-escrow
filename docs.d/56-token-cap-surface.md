---
file: ARCHITECTURE_ESSENTIALS.md
after: "get_allowed_tokens() -> Vec<Address>"
---
get_token_caps() -> Vec<TokenCap>       // IMPLEMENTED (issue #56, ADR 0019) — read-only immutable deploy-time per-token escrow amount caps (empty = no caps; a token absent from the list = uncapped); enforced on every deposit path with `TokenCapExceeded` (provisional 5600)
