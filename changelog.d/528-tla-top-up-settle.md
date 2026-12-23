Issue #528 (Phase E7): the TLA+ escrow model now covers `top_up` and split
settlement `settle`. `totalFunded` tracks the created amount plus all
top-ups, and `FundConservation` checks paid-to-payee plus paid-to-refund
plus still-held against it. `PayoutDestinationSafety` pins a split payout
to the payee and `refund_to` only. No contract change.
