Issue #512 adds the `Withdrawn` contract event for successful streamed-escrow
withdrawals. Its topics are `("withdrawn", escrow_id, payee)` and its payload
is `(amount, withdrawn_total)`; error paths emit nothing.
