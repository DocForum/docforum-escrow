---
file: docs/threat-model.md
after: "| `attester` (optional, issue #42)"
---
| `spender` (allowance-based funding, issue #116) | Call `create_escrow_from` under its own signature to fund an escrow from `payer`'s tokens up to the SEP-41 allowance `payer` granted to `spender`. Recorded in `get_escrow` for transparency | Bounded by the payer's token allowance. Gains no rights over the escrow after creation: cannot release, cannot redirect funds, and refunds always go to `payer`, because the function takes no `refund_to`. It does choose the `payee`, releaser and fee within that allowance, so a payer should only approve a spender it trusts with that amount. |
