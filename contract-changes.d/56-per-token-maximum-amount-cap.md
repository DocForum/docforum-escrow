bump: major
---
Issue #56: per-token maximum escrow amount cap (ADR 0019). Constructor gains
`token_caps: Vec<TokenCap>`, new read-only `get_token_caps()`, and provisional
error `TokenCapExceeded = 5600`; every deposit path rejects amounts over the
configured cap and `top_up` checks the resulting total. Outbound paths are
unchanged.
