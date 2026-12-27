---
file: ARCHITECTURE_ESSENTIALS.md
after: "payload `(contributor, refund_amount)`"
---
- `migrate`  — topic `("migrate", escrow_id)`,  payload `(source, destination, new_escrow_id)`, published by the old deployment; the new one publishes an `ESCROW` snapshot with action `migrate`
