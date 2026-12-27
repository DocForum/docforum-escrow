/** Lifecycle snapshots: topics are `("ESCROW", action, escrow_id)`. */
export const ESCROW_TOPIC_NAMESPACE = "ESCROW" as const;

/**
 * Events that change one field of an escrow without publishing a snapshot.
 * Their topics are `(action, escrow_id)` (issue #346):
 *   pay_xfer  -> (escrow_id) (old_payee, new_payee)
 *   rotate    -> (escrow_id) (old_releaser, new_releaser)
 *   top_up    -> (escrow_id) (amount, updated_amount)
 *   accepted  -> (escrow_id) (payee, accepted_at)
 *   contrib   -> (escrow_id) (payer, amount, funded)
 *   claimed   -> (escrow_id) (contributor, refund_amount)
 *   settled   -> (escrow_id) (payee_amount, payer_amount)
 *   refund_deadline_extended -> (escrow_id) { old_deadline, new_deadline }
 *
 * `settle` publishes no ESCROW snapshot, because the record is reclaimed on
 * settlement (docs/adr/0013). The last topic is a `#[contractevent]`, so its
 * payload is a map rather than a tuple (issue #593).
 */
export const PARTIAL_TOPICS = [
  "pay_xfer",
  "rotate",
  "top_up",
  "accepted",
  "contrib",
  "claimed",
  "settled",
  "refund_deadline_extended",
] as const;

export type PartialAction = (typeof PARTIAL_TOPICS)[number];

/**
 * Recurring schedule events: topics are `("schedule", action, schedule_id)`
 * (contracts/escrow/src/recurring.rs, issue #594):
 *   created -> (payer, payee, token, amount, period_seconds, total_periods, first_due)
 *   funded  -> (escrow_id, periods_funded, next_due)
 *   cancel  -> (payer, periods_funded)
 */
export const SCHEDULE_TOPIC_NAMESPACE = "schedule" as const;

/**
 * Every top-level contract event topic subscribed to by `indexer/project.ts`
 * and handled by `indexer/src/mappings/index.ts`.
 */
export const SUBSCRIBED_TOPICS: readonly string[] = [
  ESCROW_TOPIC_NAMESPACE,
  ...PARTIAL_TOPICS,
  SCHEDULE_TOPIC_NAMESPACE,
];
