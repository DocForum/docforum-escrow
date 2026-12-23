---
file: ROADMAP.md
section: Phase E5 — Contract features
---
- [x] Allowance-based funding via `transfer_from` (issue #116): `create_escrow_from(spender, payer, …)` lets a pre-approved spender open an escrow on the payer's behalf using the payer's SEP-41 token allowance without the payer signing the call. Runs the identical balance-delta check, gates on emergency pause and token allowlist, records `spender: Option<Address>` in `EscrowData` (bumping `StoredEscrow` to V2 with in-memory V1 upgrade), and grants the spender no post-creation rights (refunds always go to `refund_to`/payer). Tests: `contracts/escrow/tests/create_escrow_from.rs` and `contracts/escrow/tests/storage_layout.rs`. **Not yet on testnet.**
