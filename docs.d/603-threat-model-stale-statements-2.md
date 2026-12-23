---
file: docs/threat-model.md
after: "| T26 — Keeper drains a schedule beyond the payer's authorisation |"
---
| T603 — Split payout misdirects funds or overpays a recipient | `tests/split_payouts.rs` (rounding dust to last recipient, invalid totals and duplicate recipients, fee before net, more than eight recipients), `tests/split_settlement.rs` (multi-payee split rejected by `settle`) | Covered |
