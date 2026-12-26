---
file: ARCHITECTURE_ESSENTIALS.md
after: 'topic `("paused", admin)` / `("unpaused", admin)`'
---
- `settled` — topic `("settled", escrow_id)`, payload `(payee_amount, payer_amount)`, from `settle`. No `ESCROW` snapshot is published: the escrow becomes `Released` (only its `Status` entry remains), so consumers must handle this event themselves. `payee_amount` is what the payee received, net of any protocol fee; `payer_amount` went to `refund_to`.
- `RefundDeadlineExtended` — topic `("refund_deadline_extended", escrow_id)`, payload `{ old_deadline, new_deadline }`, from `extend_refund_after`. No `ESCROW` snapshot is published, so the new deadline is in this event and `get_escrow` only.
- `schedule` `created` — topic `("schedule", "created", schedule_id)`, payload `(payer, payee, token, amount, period_seconds, total_periods, first_due)`, from `create_schedule`. The schedule's `condition_ref`, releaser and refund window are stored but not published.
- `schedule` `funded` — topic `("schedule", "funded", schedule_id)`, payload `(escrow_id, periods_funded, next_due)`, from `fund_next`, after the new period escrow's `("ESCROW", "created", escrow_id)` snapshot in the same transaction.
- `schedule` `cancel` — topic `("schedule", "cancel", schedule_id)`, payload `(payer, periods_funded)`, from `cancel_schedule`. Period escrows already created are not affected and publish nothing.

`#[contractevent]` structs (`PayeeRefunded`, `RefundDeadlineExtended`, `Paused`, `Unpaused`) publish their struct name in snake_case as the first topic (soroban-sdk's naming, unless the attribute lists `topics = [...]`), then their `#[topic]` fields, with the other fields as a map keyed by field name. CI checks that this section covers every published event (`node scripts/check-surface-docs.mjs`, issue #605): it reads the leading `symbol_short!` topics of each `env.events().publish(...)` call and the snake_case name of each `#[contractevent]` struct under `contracts/escrow/src/`, and fails unless the topic tuple, such as `("schedule", "created"`, appears here or in a pending `docs.d/` fragment for this section.
