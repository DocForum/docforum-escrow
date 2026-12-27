import { useRef } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEscrowContext } from "./context.js";
import { isTerminalStatus } from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type { Escrow, EscrowStatus, VestingInfo } from "./types.js";

export interface UseVestingOptions {
  /** Set `false` to hold the query until the id is known. Default `true`. */
  enabled?: boolean;
  /** Override the provider's poll interval. `0` disables polling. */
  pollIntervalMs?: number;
  /** How long a fetched vesting snapshot is considered fresh. Default: React Query's. */
  staleTimeMs?: number;
  /** Default: React Query's (`true`). */
  refetchOnWindowFocus?: boolean;
  /**
   * Optional escrow status if the caller already has it (e.g. from `useEscrow`).
   * When omitted, `useVesting` reads the escrow status alongside `getVesting`
   * so polling stops automatically once the stream settles.
   */
  status?: EscrowStatus;
}

/**
 * Fetch a streamed escrow's on-chain vesting state (`getVesting`) and poll
 * while the stream is `Funded` and `claimableAmount` is below the remaining
 * unwithdrawn total (`totalAmount - withdrawnAmount`).
 *
 * Claimable grows with ledger time, not wall-clock, so the hook polls at the
 * provider interval rather than computing vesting client-side. Polling stops
 * automatically once the stream is fully vested (`claimableAmount >= totalAmount - withdrawnAmount`)
 * or settles (`Released`, `Refunded`, `Cancelled`). Pass `pollIntervalMs={0}`
 * to disable polling.
 */
export function useVesting(
  escrowId: bigint,
  options: UseVestingOptions = {},
): UseQueryResult<VestingInfo, Error> {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const queryClient = useQueryClient();
  const interval = options.pollIntervalMs ?? pollIntervalMs;
  const latestStatusRef = useRef<EscrowStatus | undefined>(undefined);

  return useQuery({
    queryKey: escrowKeys.vesting(clientKey, escrowId),
    queryFn: async () => {
      // getStatus, not getEscrow: the full record is reclaimed at settlement,
      // while the status and vesting state stay readable.
      const [vesting, status] = await Promise.all([
        client.getVesting(escrowId),
        options.status !== undefined ? Promise.resolve(undefined) : client.getStatus(escrowId),
      ]);
      if (status !== undefined) latestStatusRef.current = status;
      return vesting;
    },
    enabled: options.enabled ?? true,
    ...(options.staleTimeMs !== undefined ? { staleTime: options.staleTimeMs } : {}),
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    refetchInterval: (query) => {
      const status =
        options.status ??
        queryClient.getQueryData<Escrow>(escrowKeys.detail(clientKey, escrowId))?.status ??
        latestStatusRef.current;
      if (isTerminalStatus(status)) return false;

      const data = query.state.data;
      if (data) {
        const remaining = data.totalAmount - data.withdrawnAmount;
        if (data.claimableAmount >= remaining) return false;
      }
      return interval > 0 ? interval : false;
    },
  });
}
