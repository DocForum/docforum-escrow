---
file: ARCHITECTURE_ESSENTIALS.md
after: "- `PayeeRefunded`"
---
- `Withdrawn` — topic `("withdrawn", escrow_id, payee)`, payload `{ amount, withdrawn_total }`
