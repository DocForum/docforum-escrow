bump: minor
---
Issue #45: `transfer_payee` now rejects a split escrow (more than one payee)
with the new `SplitPayeeTransferUnsupported` error (provisional code 4501).
Before, the call succeeded and changed the stored `payee`, but release still
paid the shares fixed at creation, so the new address received nothing.
Single-payee escrows are unchanged.
