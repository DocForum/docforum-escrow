---
"@docforum/escrow-sdk": minor
---

Add `--units base|token` (default `base`) to `docforum-escrow` `create` and `top-up` commands so decimal amounts can be entered in token units via `getTokenInfo`/`parseAmount`, reject decimals under `--units base` with a hint to pass `--units token`, and format `show` and `check-solvency` text output as `<formatted> <symbol> (<base> base units)` while keeping `--json` unchanged (issue #553).

Additive only. No contract change.
