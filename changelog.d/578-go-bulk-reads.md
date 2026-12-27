Issue #578 (Phase E6): added `GetEscrows`, `NextEscrowID` and
`GetAllowedTokens` reads plus the exported `MaxGetEscrows = 24` constant to the
Go SDK (`sdk-go/`). `GetEscrows` deduplicates input ids, chunks at
`MaxGetEscrows` with bounded concurrency, merges results by id so output never
depends on chunk timing, and maps unknown and reclaimed ids to `nil` (use
`GetStatus` to tell them apart). No contract change; additive Go API, so the
next `sdk-go` tag is a minor bump (`sdk-go/VERSIONING.md`).
