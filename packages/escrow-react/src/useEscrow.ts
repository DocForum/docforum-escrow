import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEscrowContext } from "./context.js";
import { isNotFoundOrNotFundedError, isTerminalStatus } from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type { Escrow } from "./types.js";

export interface UseEscrowOptions {
  /** Set `false` to hold the query until the id is known. Default `true`. */
  enabled?: boolean;
  /** Override the provider's poll interval. `0` disables polling. */
  pollIntervalMs?: number;
  /** How long a fetched escrow is considered fresh. Default: React Query's. */
  staleTimeMs?: number;
  /** Default: React Query's (`true`). */
  refetchOnWindowFocus?: boolean;
}

/**
 * Fetch one escrow and keep it fresh until it settles.
 *
 * Polling stops automatically once the status is terminal — `Released`,
 * `Refunded` or `Cancelled` (see `isTerminalStatus`) — and never runs at all
 * for a call that already returned a terminal status. When a previously seen
 * escrow settles and the contract reclaims its full record (ADR 0013),
 * `getEscrow` rejects with `NotFoundError` / `NotFundedError`; the hook falls
 * back to `getStatus` and, if that status is terminal, returns the last known
 * snapshot with the updated terminal `status` so polling stops cleanly. An id
 * that has never been seen before still surfaces the `NotFoundError`.
 * Transient read errors keep polling as long as data is not terminal, so a
 * dropped RPC connection doesn't freeze the UI.
 */
export function useEscrow(
  escrowId: bigint,
  options: UseEscrowOptions = {},
): UseQueryResult<Escrow, Error> {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const queryClient = useQueryClient();
  const interval = options.pollIntervalMs ?? pollIntervalMs;
  const queryKey = escrowKeys.detail(clientKey, escrowId);

  return useQuery({
    queryKey,
    queryFn: async () => {
      try {
        return await client.getEscrow(escrowId);
      } catch (error) {
        if (!isNotFoundOrNotFundedError(error)) throw error;
        const previous = queryClient.getQueryData<Escrow>(queryKey);
        if (!previous) throw error;
        const status = await client.getStatus(escrowId);
        if (!isTerminalStatus(status)) throw error;
        return { ...previous, status };
      }
    },
    enabled: options.enabled ?? true,
    ...(options.staleTimeMs !== undefined ? { staleTime: options.staleTimeMs } : {}),
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    // React Query v5: returning `false` stops future refetches for this query.
    refetchInterval: (query) => {
      if (isTerminalStatus(query.state.data?.status)) return false;
      return interval > 0 ? interval : false;
    },
  });
}
