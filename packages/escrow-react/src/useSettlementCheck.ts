import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useEscrowContext } from "./context.js";
import { isTerminalStatus } from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type { SettlementCheck } from "./types.js";

/** Options for {@link useSettlementCheck}. */
export interface UseSettlementCheckOptions {
  /** Which settlement action to explain. */
  action: "release" | "refund";
  /** Address that would sign the call. Omit to hold the query. */
  caller?: string | undefined;
  /** Set `false` to hold the query until the id is known. Default `true`. */
  enabled?: boolean;
  /** Override the provider's poll interval. `0` disables polling. */
  pollIntervalMs?: number;
  /** How long a fetched check is considered fresh. Default: React Query's. */
  staleTimeMs?: number;
}

/**
 * Explains whether `release` or `refund` would succeed right now, using the
 * SDK's `canRelease`/`canRefund` preflight and the fresh escrow state.
 *
 * The check is advisory: the contract still decides. The query is held while
 * `caller` is missing and polls while the escrow is `Funded`, stopping once
 * the escrow reaches a terminal status.
 */
export function useSettlementCheck(
  escrowId: bigint,
  options: UseSettlementCheckOptions,
): UseQueryResult<SettlementCheck, Error> {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const interval = options.pollIntervalMs ?? pollIntervalMs;
  const caller = options.caller;
  const enabled = (options.enabled ?? true) && caller !== undefined;

  const escrowQuery = useQuery({
    queryKey: escrowKeys.detail(clientKey, escrowId),
    queryFn: () => client.getEscrow(escrowId),
    enabled,
    refetchInterval: (query) => {
      if (isTerminalStatus(query.state.data?.status)) return false;
      return interval > 0 ? interval : false;
    },
  });

  const escrow = escrowQuery.data;
  const status = escrow?.status;

  return useQuery({
    queryKey: [
      ...escrowKeys.settlementCheck(clientKey, escrowId, options.action, caller ?? ""),
      status ?? "loading",
      escrow?.acceptedAt?.toString() ?? "",
      escrow?.amount.toString() ?? "",
      escrow?.releaseNotBefore?.toString() ?? "",
    ],
    queryFn: () =>
      options.action === "release"
        ? client.canRelease({ escrowId, caller: caller! })
        : client.canRefund({ escrowId, caller: caller! }),
    enabled: enabled && escrow !== undefined,
    staleTime: options.staleTimeMs ?? 0,
    refetchInterval: status === "Funded" && interval > 0 ? interval : false,
  });
}
