function canonicalBatchKey(escrowIds: readonly bigint[]): string {
  if (escrowIds.length === 0) return "";
  const unique = Array.from(new Set(escrowIds));
  unique.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return unique.map((id) => id.toString()).join(",");
}

/**
 * Stable React Query keys. Exported so integrators can prefill, invalidate or
 * persist the same cache entries the hooks use.
 *
 * `clientKey` isolates two escrow deployments (e.g. two contracts) in one
 * cache. Pass the contract id as `clientKey` to `EscrowProvider`.
 *
 * Keys for one escrow share the `detail` prefix and extend it, so
 * invalidating `detail` stays cheap and `contributions` invalidation covers
 * every contributor record of that escrow:
 *
 * - `detail`        — `useEscrow` / `useEscrowTimeline`
 * - `batch`         — `useEscrows` (order-independent, deduplicated sorted key)
 * - `batches`       — prefix covering every `useEscrows` query for a client
 * - `pooled`        — `usePooledEscrow` (escrow + funding config)
 * - `contribution`  — `useContribution` for one contributor
 * - `contributions` — every contributor record of one escrow
 * - `settlementCheck` — `useSettlementCheck` for one action and caller
 * - `schedule`      — `useSchedule` for one recurring schedule
 * - `schedules`     — prefix covering every schedule query for a client
 *
 * Schedules have their own namespace (`"schedule"`, not `"escrow"`): a
 * schedule id and an escrow id are unrelated numbers, so an escrow
 * invalidation never refreshes a schedule by accident.
 * - `vesting`       — `useVesting` (streamed escrow vesting state)
 */
export const escrowKeys = {
  all: (clientKey: string) => ["docforum-escrow", "escrow", clientKey] as const,
  detail: (clientKey: string, escrowId: bigint) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString()] as const,
  batches: (clientKey: string) => ["docforum-escrow", "escrow", clientKey, "batch"] as const,
  batch: (clientKey: string, escrowIds: readonly bigint[]) =>
    ["docforum-escrow", "escrow", clientKey, "batch", canonicalBatchKey(escrowIds)] as const,
  pooled: (clientKey: string, escrowId: bigint) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString(), "pooled"] as const,
  contribution: (clientKey: string, escrowId: bigint, contributor: string) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString(), "contribution", contributor] as const,
  contributions: (clientKey: string, escrowId: bigint) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString(), "contribution"] as const,
  settlementCheck: (clientKey: string, escrowId: bigint, action: "release" | "refund", caller: string) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString(), "settlement", action, caller] as const,
  schedules: (clientKey: string) => ["docforum-escrow", "schedule", clientKey] as const,
  schedule: (clientKey: string, scheduleId: bigint) =>
    ["docforum-escrow", "schedule", clientKey, scheduleId.toString()] as const,
  vesting: (clientKey: string, escrowId: bigint) =>
    ["docforum-escrow", "escrow", clientKey, escrowId.toString(), "vesting"] as const,
} as const;
