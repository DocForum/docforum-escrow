bump: minor
---
Issue #116: allowance-based funding via SEP-41 `transfer_from`. Adds `create_escrow_from(spender, payer, …)` requiring spender auth only (payer does not sign), checking `allowance(payer, spender) >= amount` (`Error::AllowanceExhausted`) and running the exact balance-delta check. Records `spender: Option<Address>` on `EscrowData` for transparency only (no post-creation rights; refunds always go to `payer`; there is no `refund_to` argument), bumping `StoredEscrow` to V2 (`ESCROW_LAYOUT_VERSION = 2`) with automatic in-memory upgrade from V1.
