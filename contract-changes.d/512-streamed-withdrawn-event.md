bump: minor
---
Issue #512: streamed escrow withdrawals now emit a `Withdrawn` event after the
payee transfer, carrying the escrow id, payee, paid amount, and running
withdrawn total.
