# Escrow interface example

This example shows a Soroban contract using `docforum-escrow-interface` to
create and release an escrow through a nested contract call.

The calling contract must arrange authorization for the nested call. In this
example the externally authorized `caller` is both payer and releaser, so the
escrow's `require_auth` checks are satisfied by the same authorization tree.
Production integrations should choose their payer and releaser deliberately:
the escrow contract enforces who may act, not why.

The interface crate now covers the following entry points (see
`crates/escrow-interface/src/lib.rs`):

**Read-only / query functions:**
- `version` — return the contract's semantic version string
- `is_paused` — check if the emergency pause is active
- `get_allowed_tokens` — return the immutable token allowlist
- `solvency` — return (free, total) balances for a token
- `next_escrow_id` — return the next escrow ID to be assigned
- `get_escrows` — return escrow data for given IDs
- `get_unique_escrow` — given payer + condition_ref, return escrow ID or None
- `release_with_approvals` — quorum release with approver signatures
- `refund_with_approvals` — quorum refund with approver signatures

**State-mutating functions:**
- `top_up` — add funds to an existing escrow
- `accept` — accept the payee role on an escrow with requires_acceptance
- `cancel` — cancel an escrow with requires_acceptance

Run the focused example test with:

```bash
cargo test --manifest-path contracts/examples/escrow-interface/Cargo.toml
```
