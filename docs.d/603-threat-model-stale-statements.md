---
file: docs/threat-model.md
after: "  escrow is still releasable by its releaser."
---
### T603 — Split payout misdirects funds or overpays a recipient · **Medium (believed mitigated)**

- **What can go wrong:** a split escrow (issue #22, ADR 0014) pays up to
  eight recipients by basis points. A wrong share total, a duplicate or
  zero share, a contract-self recipient, or integer rounding could pay a
  recipient more than agreed or leave a share unpaid.
- **Mitigations:** `create_split_escrow` validates at creation: 1–8 unique
  recipients and no contract-self recipient (`InvalidPayeeList`,
  `TooManyPayees`, `DuplicatePayee`), and every share positive and
  totalling exactly 10,000 bps (`InvalidBasisPoints`). The list is stored
  once and has no setter. On release the fee is taken first, each
  recipient except the last gets `floor(net * bps / 10,000)`, and the last
  gets the remainder, with checked arithmetic (`SplitAmountOverflow`). All
  transfers run in one invocation, so a failed transfer (`Undeliverable`)
  reverts the whole settlement (`tests/split_payouts.rs`). `settle`
  rejects multi-payee split escrows with `SettlementNotSupported`, so the
  partial-settlement path cannot bypass split rules
  (`tests/split_settlement.rs`).
- **Residual risk:** recipients are fixed at creation and chosen by the
  payer, so a payee must read `payees` via `get_escrow` before relying on
  the escrow (same disclosure as T8). A recipient that cannot receive the
  token blocks the whole release, the same as T21 for `refund_to`.
