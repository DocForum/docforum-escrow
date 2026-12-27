import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { DEFAULT_POLL_INTERVAL_MS, useEscrowContext } from "./context.js";
import { isNotFoundError, isNotFoundOrNotFundedError, isTerminalStatus } from "./errors.js";
import { escrowKeys } from "./queryKeys.js";
import type { Escrow, EscrowStatus } from "./types.js";

/**
 * Maximum number of unique ids sent in one `client.getEscrows(ids)` call,
 * matching `@docforum/escrow-sdk`'s Soroban RPC `getLedgerEntries` per-call
 * limit (200). Longer id lists are chunked automatically.
 */
export const MAX_ESCROWS_BATCH_SIZE = 200;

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

export interface UseEscrowsOptions {
  /** Set `false` to hold the query until the ids are ready. Default `true`. */
  enabled?: boolean;
  /** Override the provider's poll interval. `0` disables polling. */
  pollIntervalMs?: number;
  /** How long a fetched batch is considered fresh. Default: React Query's. */
  staleTimeMs?: number;
  /** Default: React Query's (`true`). */
  refetchOnWindowFocus?: boolean;
}

export type UseEscrowsResult = UseQueryResult<Map<bigint, Escrow | undefined>, Error> & {
  /**
   * Resolved status for each requested id, in input order:
   * - `escrow.status` when the escrow record was returned by `getEscrows`,
   * - the result of `client.getStatus(id)` when the record came back
   *   `undefined` (reclaimed after settlement, ADR 0013), or
   * - `undefined` when `getStatus` reported `NotFound` (unknown id).
   *
   * `undefined` until the first read completes (or when `enabled: false`).
   */
  statuses: Map<bigint, EscrowStatus | undefined> | undefined;
};

interface ActiveBatchSubscription {
  readonly clientKey: string;
  readonly ids: ReadonlySet<string>;
  readonly pollIntervalMs: number;
}

interface InFlightBatch {
  readonly clientKey: string;
  readonly ids: ReadonlySet<string>;
  readonly promise: Promise<Map<bigint, Escrow | undefined>>;
}

interface SeedRecord {
  readonly seededAt: number;
  readonly staleTimeMs: number;
}

/**
 * Per-`QueryClient` coordinator that lets `useEscrows` and `useEscrow` share
 * batch results without duplicating RPC calls on mount or across poll
 * intervals, while keeping each `QueryClient` completely isolated.
 */
class BatchCoordinator {
  private readonly activeBatches = new Set<ActiveBatchSubscription>();
  private readonly inFlightBatches = new Set<InFlightBatch>();
  private readonly listeners = new Set<() => void>();
  private readonly seeded = new Map<string, SeedRecord>();
  private readonly terminalStatuses = new Map<string, EscrowStatus>();

  private key(clientKey: string, idKey: string): string {
    return `${clientKey}\0${idKey}`;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  registerBatch(subscription: ActiveBatchSubscription): () => void {
    this.activeBatches.add(subscription);
    this.notify();
    return () => {
      this.activeBatches.delete(subscription);
      this.notify();
    };
  }

  /**
   * Bitmask for `useSyncExternalStore`:
   * - bit 0 (`1`): covered by at least one mounted, enabled `useEscrows`
   * - bit 1 (`2`): polled by at least one active `useEscrows` at `<= detailIntervalMs`
   */
  getCoverageFlags(clientKey: string, idKey: string, detailIntervalMs: number): number {
    let covered = false;
    let polled = false;
    for (const batch of this.activeBatches) {
      if (batch.clientKey !== clientKey || !batch.ids.has(idKey)) continue;
      covered = true;
      if (
        detailIntervalMs > 0 &&
        batch.pollIntervalMs > 0 &&
        batch.pollIntervalMs <= detailIntervalMs
      ) {
        polled = true;
        break;
      }
    }
    return (covered ? 1 : 0) | (polled ? 2 : 0);
  }

  isPolledByBatch(clientKey: string, idKey: string, detailIntervalMs: number): boolean {
    return (this.getCoverageFlags(clientKey, idKey, detailIntervalMs) & 2) !== 0;
  }

  trackInFlight(
    clientKey: string,
    ids: ReadonlySet<string>,
    promise: Promise<Map<bigint, Escrow | undefined>>,
  ): void {
    const entry: InFlightBatch = { clientKey, ids, promise };
    this.inFlightBatches.add(entry);
    void promise.then(
      () => {
        this.inFlightBatches.delete(entry);
      },
      () => {
        this.inFlightBatches.delete(entry);
      },
    );
  }

  getInFlightBatch(
    clientKey: string,
    idKey: string,
  ): Promise<Map<bigint, Escrow | undefined>> | undefined {
    for (const entry of this.inFlightBatches) {
      if (entry.clientKey === clientKey && entry.ids.has(idKey)) {
        return entry.promise;
      }
    }
    return undefined;
  }

  markSeeded(clientKey: string, idKey: string, seededAt: number, staleTimeMs: number): void {
    this.seeded.set(this.key(clientKey, idKey), { seededAt, staleTimeMs });
  }

  getSeededStaleTime(
    queryClient: QueryClient,
    clientKey: string,
    escrowId: bigint,
  ): number | undefined {
    const record = this.seeded.get(this.key(clientKey, escrowId.toString()));
    if (!record) return undefined;
    const state = queryClient.getQueryState<Escrow>(escrowKeys.detail(clientKey, escrowId));
    if (!state || state.data === undefined || state.isInvalidated) return undefined;
    if (state.dataUpdatedAt < record.seededAt) return undefined;
    return record.staleTimeMs;
  }

  getFreshSeededEscrow(
    queryClient: QueryClient,
    clientKey: string,
    escrowId: bigint,
    sinceMs: number,
  ): Escrow | undefined {
    const record = this.seeded.get(this.key(clientKey, escrowId.toString()));
    if (!record || record.seededAt < sinceMs) return undefined;
    const state = queryClient.getQueryState<Escrow>(escrowKeys.detail(clientKey, escrowId));
    if (!state || state.data === undefined || state.isInvalidated) return undefined;
    return state.data;
  }

  recordTerminalStatus(clientKey: string, idKey: string, status: EscrowStatus): void {
    if (isTerminalStatus(status)) {
      this.terminalStatuses.set(this.key(clientKey, idKey), status);
    }
  }

  getTerminalStatus(clientKey: string, idKey: string): EscrowStatus | undefined {
    return this.terminalStatuses.get(this.key(clientKey, idKey));
  }
}

const coordinators = new WeakMap<QueryClient, BatchCoordinator>();

function coordinatorFor(queryClient: QueryClient): BatchCoordinator {
  let coordinator = coordinators.get(queryClient);
  if (!coordinator) {
    coordinator = new BatchCoordinator();
    coordinators.set(queryClient, coordinator);
  }
  return coordinator;
}

/**
 * Associates each `Map<bigint, Escrow | undefined>` returned by `useEscrows`
 * with its resolved per-id status map without wrapping the cached `Map` value.
 */
const batchStatuses = new WeakMap<
  Map<bigint, Escrow | undefined>,
  Map<bigint, EscrowStatus | undefined>
>();

const EMPTY_ESCROW_MAP = new Map<bigint, Escrow | undefined>();
const EMPTY_STATUS_MAP = new Map<bigint, EscrowStatus | undefined>();
batchStatuses.set(EMPTY_ESCROW_MAP, EMPTY_STATUS_MAP);

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function hasBatchQueryForId(
  queryClient: QueryClient,
  clientKey: string,
  idKey: string,
): boolean {
  const queries = queryClient.getQueryCache().findAll({
    queryKey: escrowKeys.batches(clientKey),
  });
  for (const query of queries) {
    const encodedIds = query.queryKey[4];
    if (typeof encodedIds !== "string" || encodedIds.length === 0) continue;
    if (encodedIds === idKey || encodedIds.split(",").includes(idKey)) {
      return true;
    }
  }
  return false;
}

function deduplicateIds(escrowIds: readonly bigint[]): readonly bigint[] {
  const seen = new Set<bigint>();
  const unique: bigint[] = [];
  for (const id of escrowIds) {
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

function hasNonTerminalEscrow(
  map: Map<bigint, Escrow | undefined>,
  coordinator: BatchCoordinator,
  clientKey: string,
): boolean {
  const resolved = batchStatuses.get(map);
  for (const [id, entry] of map) {
    if (entry !== undefined) {
      if (!isTerminalStatus(entry.status)) return true;
      continue;
    }
    const status = resolved?.get(id) ?? coordinator.getTerminalStatus(clientKey, id.toString());
    if (status !== undefined && !isTerminalStatus(status)) return true;
  }
  return false;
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
 *
 * When a `useEscrows` batch query covering `escrowId` is mounted on the same
 * page (or has just seeded the detail cache), `useEscrow` reuses its cached
 * and polled result instead of issuing a duplicate `getEscrow` RPC call.
 */
export function useEscrow(
  escrowId: bigint,
  options: UseEscrowOptions = {},
): UseQueryResult<Escrow, Error> {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const queryClient = useQueryClient();
  const coordinator = coordinatorFor(queryClient);
  const interval = options.pollIntervalMs ?? pollIntervalMs;
  const idKey = escrowId.toString();
  const queryKey = escrowKeys.detail(clientKey, escrowId);

  const coverageFlags = useSyncExternalStore(
    coordinator.subscribe,
    () => coordinator.getCoverageFlags(clientKey, idKey, interval),
    () => 0,
  );
  const coveredByBatch = (coverageFlags & 1) !== 0;
  const polledByBatch = (coverageFlags & 2) !== 0;

  const effectiveStaleTime =
    options.staleTimeMs !== undefined
      ? options.staleTimeMs
      : coveredByBatch
        ? Infinity
        : coordinator.getSeededStaleTime(queryClient, clientKey, escrowId);

  return useQuery({
    queryKey,
    queryFn: async () => {
      const startedAt = Date.now();
      let inFlight = coordinator.getInFlightBatch(clientKey, idKey);
      if (!inFlight && hasBatchQueryForId(queryClient, clientKey, idKey)) {
        // Allow a sibling `useEscrows` mounted in the same commit to start its
        // batch request before deciding whether to fall back to `getEscrow`.
        await Promise.resolve();
        inFlight = coordinator.getInFlightBatch(clientKey, idKey);
        if (!inFlight) {
          const seeded = coordinator.getFreshSeededEscrow(
            queryClient,
            clientKey,
            escrowId,
            startedAt,
          );
          if (seeded !== undefined) return seeded;
        }
      }
      if (inFlight) {
        const batchResult = await inFlight;
        const fromBatch = batchResult.get(escrowId);
        if (fromBatch !== undefined) return fromBatch;
      }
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
    ...(effectiveStaleTime !== undefined ? { staleTime: effectiveStaleTime } : {}),
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    // React Query v5: returning `false` stops future refetches for this query.
    refetchInterval: (query) => {
      if (isTerminalStatus(query.state.data?.status)) return false;
      if (interval <= 0) return false;
      if (polledByBatch || coordinator.isPolledByBatch(clientKey, idKey, interval)) {
        return false;
      }
      return interval;
    },
  });
}

/**
 * Fetch many escrows in one batched `client.getEscrows(ids)` call and share
 * the results with the per-escrow `escrowKeys.detail` cache.
 *
 * - **Order-independent cache key:** `ids` are deduplicated and numerically
 *   sorted for the React Query key (`escrowKeys.batch`), while the returned
 *   `Map` preserves the caller's input order.
 * - **Cache seeding:** each defined escrow is written to
 *   `escrowKeys.detail(clientKey, id)` so a `useEscrow(id)` elsewhere on the
 *   page reads from cache without issuing a duplicate RPC call.
 * - **Polling:** polls only while at least one escrow in the set is
 *   non-terminal. Entries that come back `undefined` from `getEscrows` are
 *   resolved via `client.getStatus(id)` so settled escrows reclaimed on-chain
 *   (ADR 0013) still expose their terminal status in `statuses` and stop
 *   polling once every escrow in the set has settled.
 * - **Chunking:** lists longer than {@link MAX_ESCROWS_BATCH_SIZE} (200, the
 *   SDK's Soroban RPC `getLedgerEntries` per-call limit) are chunked
 *   automatically. An empty `ids` list returns an empty `Map` without calling
 *   the client or polling.
 */
export function useEscrows(
  escrowIds: readonly bigint[],
  options: UseEscrowsOptions = {},
): UseEscrowsResult {
  const { client, clientKey, pollIntervalMs } = useEscrowContext();
  const queryClient = useQueryClient();
  const coordinator = coordinatorFor(queryClient);
  const interval = options.pollIntervalMs ?? pollIntervalMs;
  const userEnabled = options.enabled ?? true;

  const uniqueIdsRaw = deduplicateIds(escrowIds);
  const inputOrderKey = uniqueIdsRaw.map((id) => id.toString()).join(",");
  const uniqueIds = useMemo(() => uniqueIdsRaw, [inputOrderKey]);

  const queryKey = useMemo(
    () => escrowKeys.batch(clientKey, uniqueIds),
    [clientKey, uniqueIds],
  );
  const sortedKey = queryKey[4];
  const isEmpty = uniqueIds.length === 0;
  const queryEnabled = userEnabled && !isEmpty;

  const idSet = useMemo(() => {
    const set = new Set<string>();
    for (const id of uniqueIds) {
      set.add(id.toString());
    }
    return set;
  }, [sortedKey]);

  useIsomorphicLayoutEffect(() => {
    if (!queryEnabled) return;
    return coordinator.registerBatch({
      clientKey,
      ids: idSet,
      pollIntervalMs: interval > 0 ? interval : 0,
    });
  }, [coordinator, clientKey, idSet, interval, queryEnabled]);

  const select = useCallback(
    (cached: Map<bigint, Escrow | undefined>): Map<bigint, Escrow | undefined> => {
      const ordered = new Map<bigint, Escrow | undefined>();
      const orderedStatuses = new Map<bigint, EscrowStatus | undefined>();
      const cachedStatuses = batchStatuses.get(cached);
      for (const id of uniqueIds) {
        const entry = cached.get(id);
        ordered.set(id, entry);
        orderedStatuses.set(
          id,
          entry !== undefined
            ? entry.status
            : cachedStatuses?.get(id) ?? coordinator.getTerminalStatus(clientKey, id.toString()),
        );
      }
      batchStatuses.set(ordered, orderedStatuses);
      return ordered;
    },
    [uniqueIds, coordinator, clientKey],
  );

  const query = useQuery<
    Map<bigint, Escrow | undefined>,
    Error,
    Map<bigint, Escrow | undefined>
  >({
    queryKey,
    queryFn: () => {
      const run = (async (): Promise<Map<bigint, Escrow | undefined>> => {
        const fetched = new Map<bigint, Escrow | undefined>();
        for (let i = 0; i < uniqueIds.length; i += MAX_ESCROWS_BATCH_SIZE) {
          const chunk = uniqueIds.slice(i, i + MAX_ESCROWS_BATCH_SIZE);
          const chunkResult = await client.getEscrows(chunk);
          for (const id of chunk) {
            fetched.set(id, chunkResult.get(id));
          }
        }

        const statuses = new Map<bigint, EscrowStatus | undefined>();
        const unresolvedIds: bigint[] = [];
        for (const id of uniqueIds) {
          const entry = fetched.get(id);
          const idKey = id.toString();
          if (entry !== undefined) {
            statuses.set(id, entry.status);
            if (isTerminalStatus(entry.status)) {
              coordinator.recordTerminalStatus(clientKey, idKey, entry.status);
            }
          } else {
            const knownTerminal = coordinator.getTerminalStatus(clientKey, idKey);
            if (knownTerminal !== undefined) {
              statuses.set(id, knownTerminal);
            } else {
              unresolvedIds.push(id);
            }
          }
        }

        if (unresolvedIds.length > 0) {
          const resolved = await Promise.all(
            unresolvedIds.map(async (id): Promise<readonly [bigint, EscrowStatus | undefined]> => {
              try {
                const status = await client.getStatus(id);
                return [id, status] as const;
              } catch (error) {
                if (isNotFoundError(error)) {
                  return [id, undefined] as const;
                }
                throw error;
              }
            }),
          );
          for (const [id, status] of resolved) {
            statuses.set(id, status);
            if (status !== undefined && isTerminalStatus(status)) {
              coordinator.recordTerminalStatus(clientKey, id.toString(), status);
            }
          }
        }

        const seededAt = Date.now();
        const seedStaleWindowMs =
          options.staleTimeMs ?? (interval > 0 ? interval : DEFAULT_POLL_INTERVAL_MS);

        for (const id of uniqueIds) {
          const entry = fetched.get(id);
          const idKey = id.toString();
          if (entry !== undefined) {
            queryClient.setQueryData<Escrow>(escrowKeys.detail(clientKey, id), entry, {
              updatedAt: seededAt,
            });
            coordinator.markSeeded(clientKey, idKey, seededAt, seedStaleWindowMs);
          } else {
            const resolvedStatus = statuses.get(id);
            if (resolvedStatus !== undefined) {
              // If this escrow was previously seeded while Funded and has now
              // been reclaimed after settlement (ADR 0013), update the cached
              // detail entry's status so mounted `useEscrow` hooks see the
              // terminal state and stop polling.
              queryClient.setQueryData<Escrow>(
                escrowKeys.detail(clientKey, id),
                (previous) =>
                  previous && previous.status !== resolvedStatus
                    ? { ...previous, status: resolvedStatus }
                    : previous,
              );
              if (isTerminalStatus(resolvedStatus)) {
                coordinator.markSeeded(clientKey, idKey, seededAt, seedStaleWindowMs);
              }
            }
          }
        }

        batchStatuses.set(fetched, statuses);
        return fetched;
      })();

      coordinator.trackInFlight(clientKey, idSet, run);
      return run;
    },
    enabled: queryEnabled,
    ...(isEmpty && userEnabled ? { initialData: EMPTY_ESCROW_MAP } : {}),
    ...(options.staleTimeMs !== undefined ? { staleTime: options.staleTimeMs } : {}),
    ...(options.refetchOnWindowFocus !== undefined
      ? { refetchOnWindowFocus: options.refetchOnWindowFocus }
      : {}),
    select,
    // React Query v5: returning `false` stops future refetches for this query.
    refetchInterval: (q) => {
      if (isEmpty || interval <= 0) return false;
      const data = q.state.data;
      if (!data) return interval;
      return hasNonTerminalEscrow(data, coordinator, clientKey) ? interval : false;
    },
  });

  return {
    ...query,
    statuses: query.data ? batchStatuses.get(query.data) : undefined,
  };
}
