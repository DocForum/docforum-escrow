---
"@docforum/escrow-sdk": minor
---

Add generated bindings for `EscrowOptions` and `create_escrow_with_options`
(issue #292), the additive contract entry point for any valid combination of
releasers/threshold, refund deadline, release time, payee callback, payee
acceptance, refund destination and the protocol fee pair. Legacy creation
entry points are unchanged; regenerate bindings from the contract WASM.
