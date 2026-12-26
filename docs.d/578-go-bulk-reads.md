---
file: ARCHITECTURE_ESSENTIALS.md
section: Go client (issue #128)
---
Issue #578 adds `GetEscrows` (chunked at `MaxGetEscrows = 24` with bounded
concurrency and `nil` entries for unknown or reclaimed ids), `NextEscrowID` and
`GetAllowedTokens`, wrapping `get_escrows`, `next_escrow_id` and
`get_allowed_tokens`. Additive Go API, so the next `sdk-go` tag is a minor bump.
