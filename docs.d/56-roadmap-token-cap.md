---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] Per-token maximum escrow amount cap for a guarded mainnet beta (issue #56, ADR 0019): `__constructor(allowed_tokens, pause_admin, token_caps)` stores an immutable `Vec<TokenCap>`; every deposit path (`create_escrow*`, batch items, streamed/milestone, recurring, pooled, `top_up`, `import_from`) rejects an escrow total over its token's cap with append-only `TokenCapExceeded` (provisional 5600); `top_up` checks the resulting total; `get_token_caps()` exposes the configuration. Tests: `contracts/escrow/tests/token_cap.rs`. **Not yet on testnet.**
