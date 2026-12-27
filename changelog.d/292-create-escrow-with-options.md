Issue #292 (Phase E5): add the additive `create_escrow_with_options` entry
point and its `EscrowOptions` struct, so fee + quorum, acceptance + fee,
acceptance + release time, and notify_payee + acceptance can be created in one
call. Every legacy creation entry point is unchanged. Tests in
`contracts/escrow/tests/create_with_options.rs`; generated SDK bindings,
interface snapshot and resource baseline updated.
