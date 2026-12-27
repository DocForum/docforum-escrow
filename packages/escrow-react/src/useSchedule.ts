import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { DEFAULT_POLL_INTERVAL_MS, useEscrowContext } from "./context.js";
import { escrowKeys } from "./queryKeys.js";
import type { RecurringSchedule, ScheduleState } from "./types.js";

export interface UseScheduleOptions {
  /** Set `false` to hold the query until the id is known. Default `true`. */
  enabled?: boolean;
  /** Override the provider's poll interval. `0` disables polling. */
  pollIntervalMs?: number;
  /** How long a fetched schedule is considered fresh. Default: React Query's. */
  staleTimeMs?: number;
  /** Clock source for the derived fields, for tests. Default `Date.now`. */
  now?: () => number;
}

/** What one poll reads: the stored schedule and how the ledger clock relates to the local one. */
export interface ScheduleSnapshot {
  schedule: RecurringSchedule;
  /** `ledgerCloseTime × 1000 - local time` in ms, measured at the read. */
  ledgerOffsetMs: number;
}

export type UseScheduleResult = UseQueryResult<ScheduleSnapshot, Error> & {
  /** The on-chain schedule; `undefined` until the first read. */
  schedule: RecurringSchedule | undefined;
  /** Periods not yet funded. `0` once cancelled or complete. */
  remainingPeriods: number | undefined;
  /**
   * Milliseconds of ledger time until the next period is due, floored at 0
   * (`0` means due now). `undefined` once the schedule is cancelled or complete.
   */
  nextDueInMs: number | undefined;
  /** `due`, `waiting`, `complete` or `cancelled`, as the SDK's `scheduleState` reports it. */
  state: ScheduleState | undefined;
  /** Cancelled or complete: nothing more will happen, so polling has stopped. */
  isFinished: boolean;
};

/** True once a schedule can never fund again (cancelled, or every period funded). */
export function isScheduleFinished(
  schedule: Pick<RecurringSchedule, "cancelled" | "periodsFunded" | "totalPeriods"> | undefined,
): boolean {
  if (!schedule) return false;
  return schedule.cancelled || schedule.periodsFunded >= schedule.totalPeriods;
}

/**
 * Reads one recurring schedule and derives what a payer or keeper screen
 * shows ("3 of 12 periods funded, next due in 2 days").
 *
 * `nextDueInMs` is measured on the **ledger** clock, which is the clock
 * `fund_next` compares against: each poll reads `getLedgerTime()` along with
 * the schedule, and the countdown between polls advances by the local clock
 * from that reading. It is advisory; the contract decides (a due period can
 * still fail on the payer's allowance or balance).
 *
 * Polls every `pollIntervalMs` until the schedule is cancelled or complete,
 * then stops. Pass `pollIntervalMs: 0` to disable polling.
 *
 * ```tsx
 * const { schedule, remainingPeriods, nextDueInMs, state } = useSchedule(scheduleId);
 * ```
 */
export function useSchedule(scheduleId: bigint, options: UseScheduleOptions = {}): UseScheduleResult {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const interval = options.pollIntervalMs ?? pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const now = options.now ?? Date.now;

  const query = useQuery({
    queryKey: escrowKeys.schedule(clientKey, scheduleId),
    queryFn: async (): Promise<ScheduleSnapshot> => {
      const [schedule, ledger] = await Promise.all([client.getSchedule(scheduleId), client.getLedgerTime()]);
      // Re-anchor the offset to the local clock at the read, so the countdown
      // is exact whatever `ledger.offsetMs` was measured against.
      return { schedule, ledgerOffsetMs: Number(ledger.closeTime) * 1_000 - now() };
    },
    enabled: options.enabled ?? true,
    ...(options.staleTimeMs !== undefined ? { staleTime: options.staleTimeMs } : {}),
    refetchInterval: (q) => {
      if (isScheduleFinished(q.state.data?.schedule)) return false;
      return interval > 0 ? interval : false;
    },
  });

  const data = query.data;
  const schedule = data?.schedule;
  const finished = isScheduleFinished(schedule);
  let remainingPeriods: number | undefined;
  let nextDueInMs: number | undefined;
  let state: ScheduleState | undefined;
  if (schedule && data) {
    const ledgerNowMs = now() + data.ledgerOffsetMs;
    // Same order as the SDK's `scheduleState` and the contract's `fund_next`.
    const ledgerNowSec = BigInt(Math.floor(ledgerNowMs / 1_000));
    remainingPeriods = schedule.cancelled ? 0 : Math.max(0, schedule.totalPeriods - schedule.periodsFunded);
    if (schedule.cancelled) state = "cancelled";
    else if (schedule.periodsFunded >= schedule.totalPeriods) state = "complete";
    else state = ledgerNowSec < schedule.nextDue ? "waiting" : "due";
    nextDueInMs = finished ? undefined : Math.max(0, Number(schedule.nextDue) * 1_000 - ledgerNowMs);
  }
  return { ...query, schedule, remainingPeriods, nextDueInMs, state, isFinished: finished };
}
