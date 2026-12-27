/**
 * React Testing Library tests for the escrow hooks (issues #126, #336, #337,
 * #338, #339 and #560). A fake client means no RPC, no browser and no wallet.
 */
import { StrictMode, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_POLL_INTERVAL_MS,
  EscrowProvider,
  MAX_ESCROWS_BATCH_SIZE,
  escrowKeys,
  isNotFoundError,
  isTerminalStatus,
  pooledEscrowPhase,
  useContribution,
  useEscrow,
  useEscrowActions,
  useEscrowEvents,
  useEscrows,
  useEscrowTimeline,
  usePooledEscrow,
  useSettlementCheck,
  useSchedule,
  useScheduleActions,
  useVesting,
  type ContributionRecord,
  type Escrow,
  type EscrowClientLike,
  type EscrowEvent,
  type EscrowStatus,
  type PooledEscrow,
  type RecurringSchedule,
  type VestingInfo,
} from "../src/index.js";

const payer = "GPAYER";
const payee = "GPAYEE";

function escrow(status: EscrowStatus = "Funded", refundAfter?: bigint, amount = 1_000_000n): Escrow {
  return {
    payer,
    payee,
    token: "CTOKEN",
    amount,
    conditionRef: "condition-1",
    releasers: ["GRELEASER"],
    threshold: 1,
    ...(refundAfter !== undefined ? { refundAfter } : {}),
    notifyPayee: false,
    refundTo: payer,
    requiresAcceptance: false,
    status,
  };
}

function recurring(overrides: Partial<RecurringSchedule> = {}): RecurringSchedule {
  return {
    payer,
    payee,
    token: "CTOKEN",
    amount: 500_000n,
    conditionRef: "rent",
    releaser: "GRELEASER",
    periodSeconds: 604_800n,
    totalPeriods: 12,
    periodsFunded: 3,
    nextDue: 10_000n,
    cancelled: false,
    ...overrides,
  };
}

function ledgerAt(closeTime: bigint) {
  return { closeTime, sequence: 1, offsetMs: 0 };
}

function contractError(name: string) {
  return Object.assign(new Error(`Escrow contract rejected the call: ${name}`), {
    name: `${name}Error`,
    contractError: name,
  });
}

function pooledConfig(fundingTarget = 1_000_000n, fundingDeadline = 2_000n): PooledEscrow {
  return { fundingTarget, fundingDeadline };
}

function contribution(amount = 400_000n, refunded = false): ContributionRecord {
  return { amount, refunded };
}

function preparedExtend(pendingSigners = ["GPAYER", "GRELEASER"]) {
  return {
    method: "extend_refund_after" as const,
    transaction: JSON.stringify({ method: "extend_refund_after" }),
    source: "GPAYER",
    pendingSigners,
    expiresAtLedger: 1_000,
  };
}

function vesting(overrides: Partial<VestingInfo> = {}): VestingInfo {
  return {
    schedule: { start: 1_000n, end: 2_000n },
    totalAmount: 1_000_000n,
    vestedAmount: 250_000n,
    withdrawnAmount: 0n,
    claimableAmount: 250_000n,
    ...overrides,
  };
}

function fakeClient(overrides: Partial<Record<keyof EscrowClientLike, unknown>> = {}) {
  return {
    getEscrow: vi.fn(async () => escrow()),
    getEscrows: vi.fn(async (ids: readonly bigint[]) => {
      const map = new Map<bigint, Escrow | undefined>();
      for (const id of ids) map.set(id, escrow());
      return map;
    }),
    getStatus: vi.fn(async () => "Funded" as EscrowStatus),
    createEscrow: vi.fn(async () => ({ escrowId: 2n, txHash: "create-hash" })),
    createQuorumEscrow: vi.fn(async () => ({ escrowId: 3n, txHash: "quorum-hash" })),
    release: vi.fn(async () => ({ txHash: "release-hash" })),
    refund: vi.fn(async () => ({ txHash: "refund-hash" })),
    releaseWithApprovals: vi.fn(async () => ({ txHash: "release-approvals-hash" })),
    refundWithApprovals: vi.fn(async () => ({ txHash: "refund-approvals-hash" })),
    accept: vi.fn(async () => ({ txHash: "accept-hash" })),
    cancel: vi.fn(async () => ({ txHash: "cancel-hash" })),
    topUp: vi.fn(async () => ({ txHash: "top-up-hash" })),
    contribute: vi.fn(async () => ({ txHash: "contribute-hash" })),
    claimRefund: vi.fn(async () => ({ txHash: "claim-hash" })),
    transferPayee: vi.fn(async () => ({ txHash: "transfer-hash" })),
    extendRefundAfter: vi.fn(async () => ({ txHash: "extend-hash" })),
    prepareLifecycleCall: vi.fn(async () => preparedExtend()),
    signLifecycleCall: vi.fn(async () => preparedExtend(["GRELEASER"])),
    submitLifecycleCall: vi.fn(async () => ({ txHash: "submit-hash" })),
    getPooled: vi.fn(async () => pooledConfig()),
    getContribution: vi.fn(async () => contribution()),
    canRelease: vi.fn(async () => ({ ok: true, reasons: [] })),
    canRefund: vi.fn(async () => ({ ok: true, reasons: [] })),
    getSchedule: vi.fn(async () => recurring()),
    getLedgerTime: vi.fn(async () => ledgerAt(9_000n)),
    createSchedule: vi.fn(async () => ({ scheduleId: 5n, txHash: "create-schedule-hash" })),
    fundNext: vi.fn(async () => ({ escrowId: 21n, txHash: "fund-next-hash" })),
    cancelSchedule: vi.fn(async () => ({ txHash: "cancel-schedule-hash" })),
    approveScheduleAllowance: vi.fn(async () => ({ txHash: "approve-hash" })),
    getVesting: vi.fn(async () => vesting()),
    withdraw: vi.fn(async () => ({ amount: 250_000n, txHash: "withdraw-hash" })),
    subscribe: vi.fn(() => () => {}),
    ...overrides,
  } as unknown as EscrowClientLike & Record<string, ReturnType<typeof vi.fn>>;
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false },
    },
  });
}

function wrapperFor(client: EscrowClientLike, queryClient = makeQueryClient(), pollIntervalMs = DEFAULT_POLL_INTERVAL_MS) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <EscrowProvider client={client} pollIntervalMs={pollIntervalMs}>
          {children}
        </EscrowProvider>
      </QueryClientProvider>
    );
  };
}

function strictWrapperFor(client: EscrowClientLike) {
  const Base = wrapperFor(client);
  return function StrictWrapper({ children }: { children: ReactNode }) {
    return (
      <StrictMode>
        <Base>{children}</Base>
      </StrictMode>
    );
  };
}

/** A fake `subscribe` that tracks its live subscriptions and handlers. */
function subscriptionRegistry() {
  const live = new Set<() => void>();
  const handlers: Array<(event: EscrowEvent) => void> = [];
  const options: Array<{ cursor?: string; types?: string[]; escrowId?: bigint; onError?: (error: unknown) => void }> = [];
  const subscribe = vi.fn(
    (
      handler: (event: EscrowEvent) => void,
      opts?: { cursor?: string; types?: string[]; escrowId?: bigint; onError?: (error: unknown) => void },
    ) => {
      handlers.push(handler);
      options.push(opts ?? {});
      const stop = () => { live.delete(stop); };
      live.add(stop);
      return stop;
    },
  );
  return { subscribe, live, handlers, options };
}

function event(type: EscrowEvent["type"], escrowId: bigint, cursor: string): EscrowEvent {
  return { type, escrowId, ledger: 1, cursor, transactionHash: `tx-${cursor}`, data: {} } as EscrowEvent;
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("useEscrow", () => {
  it("loads one escrow and exposes it through React Query", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEscrow(7n), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.data).toMatchObject({ payer, payee, status: "Funded", amount: 1_000_000n });
    expect(client.getEscrow).toHaveBeenCalledWith(7n);
  });

  it("stops polling as soon as a terminal status is observed", async () => {
    const client = fakeClient({
      getEscrow: vi
        .fn()
        .mockResolvedValueOnce(escrow("Funded"))
        .mockResolvedValueOnce(escrow("Released"))
        .mockResolvedValue(escrow("Released")),
    });
    const { result } = renderHook(() => useEscrow(1n), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    await waitFor(() => expect(result.current.data?.status).toBe("Released"));
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));

    // Give several would-be poll intervals a chance to fire.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(client.getEscrow).toHaveBeenCalledTimes(2);
  });

  it("does not poll an escrow that is already terminal", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Refunded")) });
    const { result } = renderHook(() => useEscrow(2n), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(client.getEscrow).toHaveBeenCalledTimes(1);
  });

  it("can be held until an id is known", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEscrow(3n, { enabled: false }), { wrapper: wrapperFor(client) });

    expect(result.current.fetchStatus).toBe("idle");
    expect(client.getEscrow).not.toHaveBeenCalled();
  });
});

describe("terminal statuses (issue #336)", () => {
  it("treats Cancelled as final and leaves only Funded open", () => {
    expect(isTerminalStatus("Cancelled")).toBe(true);
    expect(isTerminalStatus("Released")).toBe(true);
    expect(isTerminalStatus("Refunded")).toBe(true);
    expect(isTerminalStatus("Funded")).toBe(false);
    expect(isTerminalStatus(undefined)).toBe(false);
    expect(isTerminalStatus(null)).toBe(false);
  });

  it("stops polling a cancelled escrow", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Cancelled")) });
    const { result } = renderHook(() => useEscrow(20n), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    await waitFor(() => expect(result.current.data?.status).toBe("Cancelled"));
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(client.getEscrow).toHaveBeenCalledTimes(1);
  });

  it("stops the countdown for a cancelled escrow", () => {
    vi.useFakeTimers();
    let clock = 0;
    const { result } = renderHook(() =>
      useEscrowTimeline(escrow("Cancelled", 10n), { now: () => clock, intervalMs: 1_000 }),
    );

    expect(result.current.isTerminal).toBe(true);
    expect(result.current.remainingMs).toBe(10_000);

    // No timer means the countdown cannot advance while the escrow is final.
    act(() => { clock = 5_000; vi.advanceTimersByTime(5_000); });
    expect(result.current.remainingMs).toBe(10_000);
  });
});

describe("reclaimed settled escrows (issue #557)", () => {
  function sdkError(name: "NotFoundError" | "NotFundedError", contractError: "NotFound" | "NotFunded", code: number) {
    return Object.assign(new Error(`Escrow contract rejected the call: ${contractError}`), {
      name,
      contractError,
      code,
    });
  }

  it("resolves a reclaimed escrow to its terminal status via getStatus and stops polling", async () => {
    vi.useFakeTimers();
    const initial = escrow("Funded", undefined, 2_500_000n);
    const client = fakeClient({
      getEscrow: vi
        .fn()
        .mockResolvedValueOnce(initial)
        .mockRejectedValue(sdkError("NotFoundError", "NotFound", 1)),
      getStatus: vi.fn(async () => "Released" as EscrowStatus),
    });

    const { result } = renderHook(() => useEscrow(557n), {
      wrapper: wrapperFor(client, makeQueryClient(), 5_000),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data?.status).toBe("Funded");
    expect(client.getEscrow).toHaveBeenCalledTimes(1);
    expect(client.getStatus).not.toHaveBeenCalled();

    // Advance one poll interval: getEscrow fails with NotFoundError after
    // reclamation, so useEscrow falls back to getStatus and stops polling.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(result.current.isSuccess).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual({ ...initial, status: "Released" });
    expect(client.getEscrow).toHaveBeenCalledTimes(2);
    expect(client.getStatus).toHaveBeenCalledTimes(1);
    expect(client.getStatus).toHaveBeenCalledWith(557n);

    // Several more poll intervals must not trigger any further getEscrow or getStatus calls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(25_000);
    });
    expect(client.getEscrow).toHaveBeenCalledTimes(2);
    expect(client.getStatus).toHaveBeenCalledTimes(1);
  });

  it("handles NotFundedError on reclamation and preserves the last snapshot", async () => {
    vi.useFakeTimers();
    const initial = escrow("Funded", 1_000n, 750_000n);
    const client = fakeClient({
      getEscrow: vi
        .fn()
        .mockResolvedValueOnce(initial)
        .mockRejectedValue(sdkError("NotFundedError", "NotFunded", 4)),
      getStatus: vi.fn(async () => "Refunded" as EscrowStatus),
    });

    const { result } = renderHook(() => useEscrow(558n), {
      wrapper: wrapperFor(client, makeQueryClient(), 5_000),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.data?.status).toBe("Funded");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toEqual({ ...initial, status: "Refunded" });
    expect(client.getStatus).toHaveBeenCalledWith(558n);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(client.getEscrow).toHaveBeenCalledTimes(2);
    expect(client.getStatus).toHaveBeenCalledTimes(1);
  });

  it("still surfaces NotFound for an escrow id that never existed", async () => {
    const notFound = sdkError("NotFoundError", "NotFound", 1);
    const client = fakeClient({
      getEscrow: vi.fn().mockRejectedValue(notFound),
      getStatus: vi.fn(async () => "Released" as EscrowStatus),
    });

    const { result } = renderHook(() => useEscrow(999_999n, { pollIntervalMs: 0 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBe(notFound);
    expect(result.current.data).toBeUndefined();
    expect(client.getStatus).not.toHaveBeenCalled();
  });

  it("keeps polling on transient non-not-found errors without calling getStatus", async () => {
    vi.useFakeTimers();
    const initial = escrow("Funded");
    const rpcError = new Error("RPC connection dropped");
    const client = fakeClient({
      getEscrow: vi
        .fn()
        .mockResolvedValueOnce(initial)
        .mockRejectedValueOnce(rpcError)
        .mockResolvedValueOnce(escrow("Funded", undefined, 1_500_000n)),
      getStatus: vi.fn(async () => "Released" as EscrowStatus),
    });

    const { result } = renderHook(() => useEscrow(559n), {
      wrapper: wrapperFor(client, makeQueryClient(), 5_000),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.data?.status).toBe("Funded");
    expect(result.current.error).toBeNull();
    expect(result.current.isError).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(client.getEscrow).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe(rpcError);
    expect(result.current.isError).toBe(true);
    expect(client.getStatus).not.toHaveBeenCalled();

    // Still polling: recovers on the next interval.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data?.amount).toBe(1_500_000n);
    expect(client.getEscrow).toHaveBeenCalledTimes(3);
  });
});

describe("useEscrowActions", () => {
  it("releases with the hook signer and invalidates the escrow cache", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient);

    const state = renderHook(() => useEscrow(5n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));
    expect(client.getEscrow).toHaveBeenCalledTimes(1);

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.release>>;
    await act(async () => {
      outcome = await actions.result.current.release(5n);
    });

    expect(outcome).toEqual({ status: "success", data: { txHash: "release-hash" } });
    expect(client.release).toHaveBeenCalledWith({ escrowId: 5n, caller: signer });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("treats a wallet rejection as a normal outcome", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient({
      release: vi.fn(async () => { throw { code: -4, message: "User declined" }; }),
    });
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.release>>;
    await act(async () => {
      outcome = await actions.result.current.release(9n);
    });

    expect(outcome).toEqual({ status: "rejected" });
    expect(actions.result.current.error).toBeNull();
  });

  it("creates an escrow with the signer as payer", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.createEscrow>>;
    await act(async () => {
      outcome = await actions.result.current.createEscrow({
        payee,
        token: "CTOKEN",
        amount: 5n,
        conditionRef: "c",
        releaser: "GRELEASER",
      });
    });

    expect(outcome).toEqual({ status: "success", data: { escrowId: 2n, txHash: "create-hash" } });
    expect(client.createEscrow).toHaveBeenCalledWith(expect.objectContaining({ payer: signer, payee }));
  });

  it("defaults approvals to the hook signer", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    await act(async () => { await actions.result.current.releaseWithApprovals(4n); });

    expect(client.releaseWithApprovals).toHaveBeenCalledWith({ escrowId: 4n, approvers: [signer] });
  });

  it("explains the missing-signer error instead of signing with nothing", async () => {
    const client = fakeClient();
    const actions = renderHook(() => useEscrowActions(), { wrapper: wrapperFor(client) });

    await expect(actions.result.current.release(1n)).rejects.toThrow(/needs a signer/);
  });

  it("accepts as the payee and invalidates the escrow detail query", async () => {
    const signer = { address: "GPAYEE", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(31n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.accept>>;
    await act(async () => { outcome = await actions.result.current.accept(31n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "accept-hash" } });
    expect(client.accept).toHaveBeenCalledWith({ escrowId: 31n, payee: signer });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("cancels as the payer and invalidates the escrow detail query", async () => {
    const signer = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(32n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.cancel>>;
    await act(async () => { outcome = await actions.result.current.cancel(32n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "cancel-hash" } });
    expect(client.cancel).toHaveBeenCalledWith({ escrowId: 32n, payer: signer });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("tops up as the payer and invalidates the escrow detail query", async () => {
    const signer = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(33n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.topUp>>;
    await act(async () => { outcome = await actions.result.current.topUp(33n, 250_000n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "top-up-hash" } });
    expect(client.topUp).toHaveBeenCalledWith({ escrowId: 33n, payer: signer, amount: 250_000n });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("surfaces EscrowPreconditionError as a typed failure result", async () => {
    const signer = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const failure = Object.assign(new Error("top_up: escrow 34 is Refunded, not Funded."), {
      name: "EscrowPreconditionError",
      code: "NotFunded",
      method: "top_up",
    });
    const client = fakeClient({ topUp: vi.fn(async () => { throw failure; }) });
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.topUp>>;
    await act(async () => { outcome = await actions.result.current.topUp(34n, 1n); });

    expect(outcome).toEqual({
      status: "precondition",
      error: {
        name: "EscrowPreconditionError",
        code: "NotFunded",
        method: "top_up",
        message: "top_up: escrow 34 is Refunded, not Funded.",
      },
    });
    expect(actions.result.current.error).toBeNull();
  });

  it("transfers the payee as the current payee and invalidates the escrow detail query", async () => {
    const signer = { address: "GPAYEE", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(36n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.transferPayee>>;
    await act(async () => { outcome = await actions.result.current.transferPayee(36n, "GNEWPAYEE"); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "transfer-hash" } });
    expect(client.transferPayee).toHaveBeenCalledWith({
      escrowId: 36n,
      currentPayee: signer,
      newPayee: "GNEWPAYEE",
    });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("maps InvalidNewPayee to a precondition result", async () => {
    const signer = { address: "GPAYEE", signTransaction: vi.fn() } as never;
    const failure = Object.assign(new Error("transfer_payee: newPayee must not be the payer or the contract id."), {
      name: "EscrowPreconditionError",
      code: "InvalidNewPayee",
      method: "transfer_payee",
    });
    const client = fakeClient({ transferPayee: vi.fn(async () => { throw failure; }) });
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.transferPayee>>;
    await act(async () => { outcome = await actions.result.current.transferPayee(37n, "GPAYER"); });

    expect(outcome).toEqual({
      status: "precondition",
      error: {
        name: "EscrowPreconditionError",
        code: "InvalidNewPayee",
        method: "transfer_payee",
        message: "transfer_payee: newPayee must not be the payer or the contract id.",
      },
    });
    expect(actions.result.current.error).toBeNull();
  });

  it("extends the refund deadline with one signer holding both roles and invalidates the detail query", async () => {
    const signer = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(38n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.extendRefundAfter>>;
    await act(async () => { outcome = await actions.result.current.extendRefundAfter(38n, 9_000n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "extend-hash" } });
    expect(client.extendRefundAfter).toHaveBeenCalledWith({
      escrowId: 38n,
      newDeadline: 9_000n,
      payer: signer,
      releaser: signer,
    });
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("maps InvalidRefundExtension to a precondition result", async () => {
    const signer = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const failure = Object.assign(new Error("extend_refund_after: refundAfter has already passed."), {
      name: "EscrowPreconditionError",
      code: "InvalidRefundExtension",
      method: "extend_refund_after",
    });
    const client = fakeClient({ extendRefundAfter: vi.fn(async () => { throw failure; }) });
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.extendRefundAfter>>;
    await act(async () => { outcome = await actions.result.current.extendRefundAfter(39n, 9_000n); });

    expect(outcome).toEqual({
      status: "precondition",
      error: {
        name: "EscrowPreconditionError",
        code: "InvalidRefundExtension",
        method: "extend_refund_after",
        message: "extend_refund_after: refundAfter has already passed.",
      },
    });
    expect(actions.result.current.error).toBeNull();
  });

  it("prepares, hands off for the second signature, and submits an extendRefundAfter call", async () => {
    const payerSigner = { address: "GPAYER", signTransaction: vi.fn() } as never;
    const releaserSigner = { address: "GRELEASER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(40n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));

    const payerActions = renderHook(() => useEscrowActions(payerSigner), { wrapper });
    let prepared!: Awaited<ReturnType<typeof payerActions.result.current.prepareExtendRefundAfter>>;
    await act(async () => {
      prepared = await payerActions.result.current.prepareExtendRefundAfter(40n, 9_000n, {
        releaser: "GRELEASER",
      });
    });
    expect(prepared.status).toBe("success");
    expect(client.prepareLifecycleCall).toHaveBeenCalledWith({
      call: {
        method: "extend_refund_after",
        escrowId: 40n,
        payer: "GPAYER",
        releaser: "GRELEASER",
        newDeadline: 9_000n,
      },
    });
    expect(client.getEscrow).toHaveBeenCalledTimes(1);

    const releaserActions = renderHook(() => useEscrowActions(releaserSigner), { wrapper });
    let signed!: Awaited<ReturnType<typeof releaserActions.result.current.signExtendRefundAfter>>;
    await act(async () => {
      signed = await releaserActions.result.current.signExtendRefundAfter(
        (prepared as { status: "success"; data: ReturnType<typeof preparedExtend> }).data,
      );
    });
    expect(signed.status).toBe("success");
    expect(client.signLifecycleCall).toHaveBeenCalledWith(expect.objectContaining({ method: "extend_refund_after" }), releaserSigner);

    let submitted!: Awaited<ReturnType<typeof payerActions.result.current.submitExtendRefundAfter>>;
    await act(async () => {
      submitted = await payerActions.result.current.submitExtendRefundAfter(
        (signed as { status: "success"; data: ReturnType<typeof preparedExtend> }).data,
        40n,
      );
    });
    expect(submitted).toEqual({ status: "success", data: { txHash: "submit-hash" } });
    expect(client.submitLifecycleCall).toHaveBeenCalledWith(
      expect.objectContaining({ method: "extend_refund_after", pendingSigners: ["GRELEASER"] }),
      payerSigner,
      "extend_refund_after",
    );
    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });

  it("still resolves a wallet rejection for accept", async () => {
    const signer = { address: "GPAYEE", signTransaction: vi.fn() } as never;
    const client = fakeClient({
      accept: vi.fn(async () => { throw { code: -4, message: "User declined" }; }),
    });
    const actions = renderHook(() => useEscrowActions(signer), { wrapper: wrapperFor(client) });

    let outcome!: Awaited<ReturnType<typeof actions.result.current.accept>>;
    await act(async () => { outcome = await actions.result.current.accept(35n); });

    expect(outcome).toEqual({ status: "rejected" });
  });
});

describe("usePooledEscrow (issue #338)", () => {
  it("derives the funding phase from the contract's boundary rules", () => {
    expect(pooledEscrowPhase(escrow("Funded", undefined, 400_000n), pooledConfig(1_000_000n, 2_000n), 1_000)).toBe("open");
    expect(pooledEscrowPhase(escrow("Funded", undefined, 1_000_000n), pooledConfig(1_000_000n, 2_000n), 1_000)).toBe("funded");
    // The deadline itself is already past the funding window.
    expect(pooledEscrowPhase(escrow("Funded", undefined, 400_000n), pooledConfig(1_000_000n, 2_000n), 2_000)).toBe("failed");
    expect(pooledEscrowPhase(escrow("Released", undefined, 1_000_000n), pooledConfig(1_000_000n, 2_000n), 1_000)).toBe("released");
    // A failed round that closed through `claimRefund` reads `Refunded`.
    expect(pooledEscrowPhase(escrow("Refunded", undefined, 0n), pooledConfig(1_000_000n, 2_000n), 3_000)).toBe("failed");
  });

  it("returns the escrow, funding config and open phase for an unfunded pool", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Funded", undefined, 400_000n)) });
    const { result } = renderHook(() => usePooledEscrow(40n, { now: () => 1_000 }), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(result.current.escrow?.amount).toBe(400_000n);
    expect(result.current.pooled?.fundingTarget).toBe(1_000_000n);
    expect(result.current.phase).toBe("open");
    expect(result.current.isSettled).toBe(false);
    expect(client.getPooled).toHaveBeenCalledWith(40n);
  });

  it("reports funded once the target is reached", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Funded", undefined, 1_000_000n)) });
    const { result } = renderHook(() => usePooledEscrow(41n, { now: () => 1_000 }), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.phase).toBe("funded"));
    expect(result.current.isSettled).toBe(false);
  });

  it("stops polling a failed pool even though it stays Funded on-chain", async () => {
    const client = fakeClient({
      getEscrow: vi.fn(async () => escrow("Funded", undefined, 400_000n)),
      getPooled: vi.fn(async () => pooledConfig(1_000_000n, 1_000n)),
    });
    const { result } = renderHook(() => usePooledEscrow(42n, { now: () => 2_000, pollIntervalMs: 20 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.phase).toBe("failed"));
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(client.getEscrow).toHaveBeenCalledTimes(1);
    expect(client.getPooled).toHaveBeenCalledTimes(1);
  });

  it("stops polling once the pool is released", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Released", undefined, 1_000_000n)) });
    const { result } = renderHook(() => usePooledEscrow(43n, { now: () => 1_000, pollIntervalMs: 20 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.phase).toBe("released"));
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(client.getEscrow).toHaveBeenCalledTimes(1);
    expect(client.getPooled).toHaveBeenCalledTimes(1);
  });

  it("keeps polling while the phase is open", async () => {
    const client = fakeClient({ getEscrow: vi.fn(async () => escrow("Funded", undefined, 400_000n)) });
    renderHook(() => usePooledEscrow(44n, { now: () => 1_000, pollIntervalMs: 20 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(client.getPooled.mock.calls.length).toBeGreaterThan(1));
  });

  it("loads one contribution and stays idle without an address", async () => {
    const client = fakeClient();
    const loaded = renderHook(() => useContribution(45n, "GCONTRIBUTOR"), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(loaded.result.current.isSuccess).toBe(true));
    expect(loaded.result.current.data).toEqual({ amount: 400_000n, refunded: false });
    expect(client.getContribution).toHaveBeenCalledWith(45n, "GCONTRIBUTOR");

    const empty = renderHook(() => useContribution(45n, undefined), { wrapper: wrapperFor(client) });
    expect(empty.result.current.fetchStatus).toBe("idle");
    expect(client.getContribution).toHaveBeenCalledTimes(1);
  });

  it("contributes and invalidates the pooled and contribution queries", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const pool = renderHook(() => usePooledEscrow(46n, { now: () => 1_000 }), { wrapper });
    await waitFor(() => expect(pool.result.current.isSuccess).toBe(true));
    const record = renderHook(() => useContribution(46n, "GSIGNER"), { wrapper });
    await waitFor(() => expect(record.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.contribute>>;
    await act(async () => { outcome = await actions.result.current.contribute(46n, 250_000n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "contribute-hash" } });
    expect(client.contribute).toHaveBeenCalledWith({ escrowId: 46n, payer: signer, amount: 250_000n });
    await waitFor(() => expect(client.getPooled).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.getContribution).toHaveBeenCalledTimes(2));
  });

  it("claims a failed round and invalidates the pooled and contribution queries", async () => {
    const signer = { address: "GSIGNER", signTransaction: vi.fn() } as never;
    const client = fakeClient();
    const wrapper = wrapperFor(client);
    const pool = renderHook(() => usePooledEscrow(47n, { now: () => 3_000 }), { wrapper });
    await waitFor(() => expect(pool.result.current.isSuccess).toBe(true));
    const record = renderHook(() => useContribution(47n, "GSIGNER"), { wrapper });
    await waitFor(() => expect(record.result.current.isSuccess).toBe(true));

    const actions = renderHook(() => useEscrowActions(signer), { wrapper });
    let outcome!: Awaited<ReturnType<typeof actions.result.current.claimRefund>>;
    await act(async () => { outcome = await actions.result.current.claimRefund(47n); });

    expect(outcome).toEqual({ status: "success", data: { txHash: "claim-hash" } });
    expect(client.claimRefund).toHaveBeenCalledWith({ escrowId: 47n, contributor: signer });
    await waitFor(() => expect(client.getPooled).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.getContribution).toHaveBeenCalledTimes(2));
  });
});

describe("useEscrowEvents (issue #339)", () => {
  it("streams events into a bounded list and exposes the latest cursor", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const { result } = renderHook(() => useEscrowEvents({ escrowId: 50n, maxEvents: 2 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.subscribed).toBe(true));
    expect(registry.subscribe).toHaveBeenCalledTimes(1);
    expect(registry.options[0]).toMatchObject({ escrowId: 50n });

    act(() => {
      registry.handlers[0](event("created", 50n, "cursor-1"));
      registry.handlers[0](event("released", 50n, "cursor-2"));
      registry.handlers[0](event("refunded", 50n, "cursor-3"));
    });

    expect(result.current.events.map((each) => each.cursor)).toEqual(["cursor-2", "cursor-3"]);
    expect(result.current.cursor).toBe("cursor-3");
    expect(result.current.error).toBeUndefined();
  });

  it("resumes from the provided cursor and cache key", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const { result } = renderHook(() => useEscrowEvents({ cursor: "saved-cursor" }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.subscribed).toBe(true));
    expect(registry.options[0]).toMatchObject({ cursor: "saved-cursor" });
    expect(result.current.cursor).toBe("saved-cursor");
  });

  it("keeps exactly one live subscription under StrictMode and stops it on unmount", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const { unmount } = renderHook(() => useEscrowEvents(), { wrapper: strictWrapperFor(client) });

    await waitFor(() => expect(registry.live.size).toBe(1));
    expect(registry.subscribe).toHaveBeenCalledTimes(2);

    unmount();
    expect(registry.live.size).toBe(0);
  });

  it("stops the previous subscription when the filter changes", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const { rerender } = renderHook(({ escrowId }) => useEscrowEvents({ escrowId }), {
      wrapper: wrapperFor(client),
      initialProps: { escrowId: 51n },
    });

    await waitFor(() => expect(registry.live.size).toBe(1));

    rerender({ escrowId: 52n });

    await waitFor(() => expect(registry.subscribe).toHaveBeenCalledTimes(2));
    expect(registry.live.size).toBe(1);
    expect(registry.options[1]).toMatchObject({ escrowId: 52n });
  });

  it("surfaces an expired cursor as state instead of crashing", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const { result } = renderHook(() => useEscrowEvents({ cursor: "too-old" }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.subscribed).toBe(true));
    const expired = Object.assign(new Error("cursor outside retention"), { name: "EventCursorExpiredError" });
    act(() => { registry.options[0].onError?.(expired); });

    expect(result.current.error).toBe(expired);
    expect(result.current.cursorExpired).toBe(true);
  });

  it("reports a client without subscribe as state", async () => {
    const client = fakeClient({ subscribe: undefined });
    const { result } = renderHook(() => useEscrowEvents(), { wrapper: wrapperFor(client) });

    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.error?.message).toMatch(/subscribe\(\)/);
    expect(result.current.subscribed).toBe(false);
  });

  it("invalidates the detail query for escrows named in events", async () => {
    const registry = subscriptionRegistry();
    const client = fakeClient({ subscribe: registry.subscribe });
    const wrapper = wrapperFor(client);
    const state = renderHook(() => useEscrow(53n), { wrapper });
    await waitFor(() => expect(state.result.current.isSuccess).toBe(true));
    expect(client.getEscrow).toHaveBeenCalledTimes(1);

    renderHook(() => useEscrowEvents(), { wrapper });
    await waitFor(() => expect(registry.subscribe).toHaveBeenCalledTimes(1));

    act(() => { registry.handlers[0](event("released", 53n, "cursor-e")); });

    await waitFor(() => expect(client.getEscrow).toHaveBeenCalledTimes(2));
  });
});

describe("useSettlementCheck (issue #561)", () => {
  it("refetches when acceptance lands and exposes the new reason", async () => {
    const unaccepted = { ...escrow("Funded"), requiresAcceptance: true };
    const accepted = { ...unaccepted, acceptedAt: 1_700_000_000n };
    const client = fakeClient({
      getEscrow: vi.fn().mockResolvedValueOnce(unaccepted).mockResolvedValue(accepted),
      canRelease: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, reasons: ["AcceptanceRequired"], reason: "AcceptanceRequired" })
        .mockResolvedValue({ ok: true, reasons: [] }),
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useSettlementCheck(60n, { action: "release", caller: "GRELEASER" }),
      { wrapper: wrapperFor(client, queryClient) },
    );

    await waitFor(() => expect(result.current.data?.reason).toBe("AcceptanceRequired"));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: escrowKeys.detail("default", 60n), exact: true });
    });
    await waitFor(() => expect(result.current.data?.ok).toBe(true));
    expect(client.canRelease).toHaveBeenLastCalledWith({ escrowId: 60n, caller: "GRELEASER" });
    expect(client.canRelease).toHaveBeenCalledTimes(2);
  });

  it("stops polling once the escrow is terminal", async () => {
    const client = fakeClient({
      getEscrow: vi.fn(async () => escrow("Released")),
      canRefund: vi.fn(async () => ({ ok: false, reasons: ["NotFunded"], reason: "NotFunded" })),
    });
    const { result } = renderHook(
      () => useSettlementCheck(61n, { action: "refund", caller: "GRELEASER", pollIntervalMs: 20 }),
      { wrapper: wrapperFor(client) },
    );

    await waitFor(() => expect(result.current.data?.reason).toBe("NotFunded"));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(client.getEscrow).toHaveBeenCalledTimes(1);
    expect(client.canRefund).toHaveBeenCalledTimes(1);
  });

  it("runs no query without a caller", () => {
    const client = fakeClient();
    const { result } = renderHook(() => useSettlementCheck(62n, { action: "release" }), {
      wrapper: wrapperFor(client),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(client.getEscrow).not.toHaveBeenCalled();
    expect(client.canRelease).not.toHaveBeenCalled();
  });
});

describe("useEscrowTimeline", () => {
  it("counts down in ledger time and stops at the deadline", () => {
    vi.useFakeTimers();
    let clock = 0;
    const deadline = 10n;
    const { result } = renderHook(() =>
      useEscrowTimeline(escrow("Funded", deadline), { now: () => clock, intervalMs: 1_000 }),
    );

    expect(result.current.hasDeadline).toBe(true);
    expect(result.current.remainingMs).toBe(10_000);
    expect(result.current.expired).toBe(false);

    act(() => { clock = 4_000; vi.advanceTimersByTime(1_000); });
    expect(result.current.remainingMs).toBe(6_000);

    act(() => { clock = 12_000; vi.advanceTimersByTime(1_000); });
    expect(result.current.remainingMs).toBe(0);
    expect(result.current.expired).toBe(true);
  });

  it("applies a ledger clock offset instead of trusting the local clock", () => {
    const { result } = renderHook(() =>
      useEscrowTimeline(escrow("Funded", 100n), { now: () => 0, ledgerTimeOffsetMs: 95_000 }),
    );

    expect(result.current.ledgerNowMs).toBe(95_000);
    expect(result.current.remainingMs).toBe(5_000);
    expect(result.current.expired).toBe(false);
  });

  it("reports no deadline and never expires for an escrow without refundAfter", () => {
    const { result } = renderHook(() => useEscrowTimeline(escrow("Funded")));

    expect(result.current.hasDeadline).toBe(false);
    expect(result.current.remainingMs).toBeUndefined();
    expect(result.current.expired).toBe(false);
  });

  it("treats a settled escrow as terminal even past its old deadline", () => {
    const { result } = renderHook(() =>
      useEscrowTimeline(escrow("Released", 10n), { now: () => 1_000_000 }),
    );

    expect(result.current.isTerminal).toBe(true);
    expect(isTerminalStatus(result.current.status)).toBe(true);
  });
});

describe("cache keys", () => {
  it("scopes keys by client and stringifies the bigint id", () => {
    expect(escrowKeys.detail("contract", 9n)).toEqual(["docforum-escrow", "escrow", "contract", "9"]);
    expect(escrowKeys.all("contract")).toEqual(["docforum-escrow", "escrow", "contract"]);
    expect(escrowKeys.pooled("contract", 9n)).toEqual(["docforum-escrow", "escrow", "contract", "9", "pooled"]);
    expect(escrowKeys.contribution("contract", 9n, "G")).toEqual([
      "docforum-escrow",
      "escrow",
      "contract",
      "9",
      "contribution",
      "G",
    ]);
    expect(escrowKeys.contributions("contract", 9n)).toEqual([
      "docforum-escrow",
      "escrow",
      "contract",
      "9",
      "contribution",
    ]);
    expect(escrowKeys.batches("contract")).toEqual(["docforum-escrow", "escrow", "contract", "batch"]);
    expect(escrowKeys.batch("contract", [10n, 2n, 9n, 2n])).toEqual([
      "docforum-escrow",
      "escrow",
      "contract",
      "batch",
      "2,9,10",
    ]);
    expect(escrowKeys.batch("contract", [9n, 10n, 2n])).toEqual(
      escrowKeys.batch("contract", [2n, 9n, 10n]),
    );
    expect(escrowKeys.batch("contract", [])).toEqual([
      "docforum-escrow",
      "escrow",
      "contract",
      "batch",
      "",
    ]);
    expect(escrowKeys.vesting("contract", 9n)).toEqual([
      "docforum-escrow",
      "escrow",
      "contract",
      "9",
      "vesting",
    ]);
  });
});

describe("useEscrows (issue #560)", () => {
  it("loads a batch of escrows in input order via getEscrows", async () => {
    const e1 = escrow("Funded", undefined, 100n);
    const e2 = escrow("Released", undefined, 200n);
    const e3 = escrow("Funded", undefined, 300n);
    const records = new Map<bigint, Escrow | undefined>([
      [1n, e1],
      [2n, e2],
      [3n, e3],
    ]);
    const client = fakeClient({
      getEscrows: vi.fn(async (ids: readonly bigint[]) => {
        const out = new Map<bigint, Escrow | undefined>();
        for (const id of ids) out.set(id, records.get(id));
        return out;
      }),
    });

    const { result } = renderHook(() => useEscrows([3n, 1n, 2n]), {
      wrapper: wrapperFor(client, makeQueryClient(), 0),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(client.getEscrows).toHaveBeenCalledTimes(1);
    expect(client.getEscrows).toHaveBeenCalledWith([3n, 1n, 2n]);
    expect(Array.from(result.current.data!.keys())).toEqual([3n, 1n, 2n]);
    expect(result.current.data?.get(3n)?.amount).toBe(300n);
    expect(result.current.data?.get(1n)?.amount).toBe(100n);
    expect(result.current.data?.get(2n)?.status).toBe("Released");
    expect(Array.from(result.current.statuses!.entries())).toEqual([
      [3n, "Funded"],
      [1n, "Funded"],
      [2n, "Released"],
    ]);
    expect(client.getStatus).not.toHaveBeenCalled();
  });

  it("uses an order-independent cache key while preserving each caller's input order", async () => {
    const e1 = escrow("Funded", undefined, 111n);
    const e2 = escrow("Funded", undefined, 222n);
    const client = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, e1], [2n, e2]])),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 0);

    const first = renderHook(() => useEscrows([2n, 1n, 2n], { staleTimeMs: 60_000 }), { wrapper });
    await waitFor(() => expect(first.result.current.isSuccess).toBe(true));
    expect(Array.from(first.result.current.data!.keys())).toEqual([2n, 1n]);

    // Different input order for the same id set hits the same cache key.
    const second = renderHook(() => useEscrows([1n, 2n], { staleTimeMs: 60_000 }), { wrapper });
    await waitFor(() => expect(second.result.current.isSuccess).toBe(true));
    expect(Array.from(second.result.current.data!.keys())).toEqual([1n, 2n]);
    expect(client.getEscrows).toHaveBeenCalledTimes(1);

    // Reordering ids in place updates result order without refetching.
    const { result: reordered, rerender } = renderHook(
      ({ ids }) => useEscrows(ids, { staleTimeMs: 60_000 }),
      { wrapper, initialProps: { ids: [1n, 2n] as readonly bigint[] } },
    );
    await waitFor(() => expect(reordered.current.isSuccess).toBe(true));
    expect(Array.from(reordered.current.data!.keys())).toEqual([1n, 2n]);
    rerender({ ids: [2n, 1n] });
    expect(Array.from(reordered.current.data!.keys())).toEqual([2n, 1n]);
    expect(client.getEscrows).toHaveBeenCalledTimes(1);
  });

  it("seeds escrowKeys.detail entries so a subsequent useEscrow does not refetch", async () => {
    const e1 = escrow("Funded", undefined, 500n);
    const e2 = escrow("Funded", undefined, 750n);
    const client = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, e1], [2n, e2]])),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 5_000);

    const batch = renderHook(() => useEscrows([1n, 2n]), { wrapper });
    await waitFor(() => expect(batch.result.current.isSuccess).toBe(true));

    expect(queryClient.getQueryData(escrowKeys.detail("default", 1n))).toEqual(e1);
    expect(queryClient.getQueryData(escrowKeys.detail("default", 2n))).toEqual(e2);

    // Mount useEscrow elsewhere on the page (no explicit staleTimeMs).
    const detail = renderHook(() => useEscrow(1n), { wrapper });
    expect(detail.result.current.data).toEqual(e1);
    expect(detail.result.current.isSuccess).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(client.getEscrow).not.toHaveBeenCalled();

    // Even after the batch unmounts, a freshly mounted detail hook within the
    // poll window still reuses the seeded cache entry without refetching.
    batch.unmount();
    const detailAfterUnmount = renderHook(() => useEscrow(2n), { wrapper });
    expect(detailAfterUnmount.result.current.data).toEqual(e2);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(client.getEscrow).not.toHaveBeenCalled();
  });

  it("makes one RPC call per interval when useEscrows and useEscrow are mounted together", async () => {
    let tick = 0;
    const client = fakeClient({
      getEscrows: vi.fn(async (ids: readonly bigint[]) => {
        tick += 1;
        const map = new Map<bigint, Escrow | undefined>();
        for (const id of ids) {
          map.set(id, escrow("Funded", undefined, BigInt(tick) * 100n + id));
        }
        return map;
      }),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 30);

    // Mount useEscrow BEFORE useEscrows in the same component to exercise the
    // harder render/subscribe ordering as well.
    const { result } = renderHook(
      () => ({
        detail: useEscrow(1n),
        batch: useEscrows([1n, 2n]),
      }),
      { wrapper },
    );

    await waitFor(() => expect(client.getEscrows.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(client.getEscrow).not.toHaveBeenCalled();
    expect(result.current.detail.data?.amount).toBe(result.current.batch.data?.get(1n)?.amount);
    expect(result.current.detail.data?.amount).toBeGreaterThanOrEqual(301n);
  });

  it("resumes useEscrow polling if the covering useEscrows hook unmounts", async () => {
    const client = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, escrow("Funded")]])),
      getEscrow: vi.fn(async () => escrow("Funded")),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 25);

    const batch = renderHook(() => useEscrows([1n]), { wrapper });
    const detail = renderHook(() => useEscrow(1n), { wrapper });

    await waitFor(() => expect(client.getEscrows.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(client.getEscrow).not.toHaveBeenCalled();

    batch.unmount();

    await waitFor(() => expect(client.getEscrow.mock.calls.length).toBeGreaterThanOrEqual(1));
    expect(detail.result.current.data?.status).toBe("Funded");
  });

  it("stops polling once every returned escrow becomes terminal", async () => {
    const client = fakeClient({
      getEscrows: vi
        .fn()
        .mockResolvedValueOnce(
          new Map<bigint, Escrow | undefined>([
            [1n, escrow("Funded")],
            [2n, escrow("Released")],
          ]),
        )
        .mockResolvedValueOnce(
          new Map<bigint, Escrow | undefined>([
            [1n, escrow("Cancelled")],
            [2n, escrow("Released")],
          ]),
        )
        .mockResolvedValue(
          new Map<bigint, Escrow | undefined>([
            [1n, escrow("Cancelled")],
            [2n, escrow("Released")],
          ]),
        ),
    });

    const { result } = renderHook(() => useEscrows([1n, 2n]), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    await waitFor(() => expect(result.current.data?.get(1n)?.status).toBe("Cancelled"));
    expect(client.getEscrows).toHaveBeenCalledTimes(2);

    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(client.getEscrows).toHaveBeenCalledTimes(2);
  });

  it("does not poll when all returned escrows are already terminal", async () => {
    const client = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([
        [1n, escrow("Released")],
        [2n, escrow("Refunded")],
      ])),
    });

    const { result } = renderHook(() => useEscrows([1n, 2n]), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.getEscrows).toHaveBeenCalledTimes(1);
  });

  it("resolves undefined reclaimed ids via getStatus, updates detail cache, and stops polling", async () => {
    const funded1 = escrow("Funded", undefined, 100n);
    const client = fakeClient({
      getEscrows: vi
        .fn()
        .mockResolvedValueOnce(
          new Map<bigint, Escrow | undefined>([
            [1n, funded1],
            [2n, undefined], // already reclaimed after settlement
          ]),
        )
        .mockResolvedValueOnce(
          new Map<bigint, Escrow | undefined>([
            [1n, undefined], // settled & reclaimed between polls
            [2n, undefined],
          ]),
        ),
      getStatus: vi.fn(async (id: bigint): Promise<EscrowStatus> =>
        id === 1n ? "Released" : "Refunded",
      ),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 25);

    const { result } = renderHook(
      () => ({
        batch: useEscrows([1n, 2n]),
        detail: useEscrow(1n),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.batch.statuses?.get(1n)).toBe("Released"));
    expect(result.current.batch.data?.get(1n)).toBeUndefined();
    expect(result.current.batch.data?.get(2n)).toBeUndefined();
    expect(result.current.batch.statuses?.get(2n)).toBe("Refunded");
    // Co-mounted useEscrow(1n) transitioned from Funded -> Released without calling getEscrow.
    expect(result.current.detail.data?.status).toBe("Released");
    expect(client.getEscrow).not.toHaveBeenCalled();

    // Terminal status for 2n was resolved once on poll 1 and cached; poll 2 only queried 1n.
    expect(client.getStatus).toHaveBeenCalledTimes(2);
    expect(client.getStatus).toHaveBeenCalledWith(2n);
    expect(client.getStatus).toHaveBeenCalledWith(1n);

    // Polling stopped once both reclaimed ids were terminal.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(client.getEscrows).toHaveBeenCalledTimes(2);
    expect(client.getStatus).toHaveBeenCalledTimes(2);
  });

  it("keeps polling when getStatus reports Funded for an undefined entry, and stops on NotFound", async () => {
    const notFound = Object.assign(new Error("NotFound"), { name: "NotFoundError", code: 1 });
    expect(isNotFoundError(notFound)).toBe(true);
    expect(isNotFoundError(new Error("RPC offline"))).toBe(false);

    // Case 1: getStatus returns Funded on poll 1, then Released on poll 2.
    const laggingClient = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, undefined]])),
      getStatus: vi
        .fn()
        .mockResolvedValueOnce("Funded" as EscrowStatus)
        .mockResolvedValueOnce("Released" as EscrowStatus),
    });

    const lagging = renderHook(() => useEscrows([1n]), {
      wrapper: wrapperFor(laggingClient, makeQueryClient(), 20),
    });
    await waitFor(() => expect(lagging.result.current.statuses?.get(1n)).toBe("Released"));
    expect(laggingClient.getEscrows).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(laggingClient.getEscrows).toHaveBeenCalledTimes(2);

    // Case 2: unknown id throws NotFoundError -> undefined status, no error, stops polling.
    const unknownClient = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[999n, undefined]])),
      getStatus: vi.fn(async () => {
        throw notFound;
      }),
    });

    const unknown = renderHook(() => useEscrows([999n]), {
      wrapper: wrapperFor(unknownClient, makeQueryClient(), 20),
    });
    await waitFor(() => expect(unknown.result.current.isSuccess).toBe(true));
    expect(unknown.result.current.data?.get(999n)).toBeUndefined();
    expect(unknown.result.current.statuses?.get(999n)).toBeUndefined();
    expect(unknown.result.current.error).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unknownClient.getEscrows).toHaveBeenCalledTimes(1);
  });

  it("handles an empty id list without calling getEscrows or polling", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEscrows([]), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(result.current.isSuccess).toBe(true);
    expect(result.current.data).toBeInstanceOf(Map);
    expect(result.current.data?.size).toBe(0);
    expect(result.current.statuses?.size).toBe(0);

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(client.getEscrows).not.toHaveBeenCalled();
    expect(client.getStatus).not.toHaveBeenCalled();
  });

  it("can be held with enabled: false", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEscrows([1n, 2n], { enabled: false }), {
      wrapper: wrapperFor(client, makeQueryClient(), 20),
    });

    expect(result.current.fetchStatus).toBe("idle");
    expect(result.current.data).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(client.getEscrows).not.toHaveBeenCalled();
  });

  it("chunks id lists longer than MAX_ESCROWS_BATCH_SIZE and preserves order", async () => {
    const total = MAX_ESCROWS_BATCH_SIZE + 50;
    const ids = Array.from({ length: total }, (_, index) => BigInt(total - index));
    const chunkSizes: number[] = [];
    const client = fakeClient({
      getEscrows: vi.fn(async (chunk: readonly bigint[]) => {
        chunkSizes.push(chunk.length);
        const map = new Map<bigint, Escrow | undefined>();
        for (const id of chunk) map.set(id, escrow("Released", undefined, id));
        return map;
      }),
    });
    const queryClient = makeQueryClient();

    const { result } = renderHook(() => useEscrows(ids), {
      wrapper: wrapperFor(client, queryClient, 0),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(chunkSizes).toEqual([MAX_ESCROWS_BATCH_SIZE, 50]);
    expect(result.current.data?.size).toBe(total);
    expect(Array.from(result.current.data!.keys())).toEqual(ids);
    // Detail cache seeded across both chunks.
    expect(queryClient.getQueryData<Escrow>(escrowKeys.detail("default", ids[0]))?.amount).toBe(ids[0]);
    expect(queryClient.getQueryData<Escrow>(escrowKeys.detail("default", ids[total - 1]))?.amount).toBe(
      ids[total - 1],
    );
  });

  it("isolates batch coordination across different clientKeys", async () => {
    const clientA = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, escrow("Funded", undefined, 10n)]])),
    });
    const clientB = fakeClient({
      getEscrow: vi.fn(async () => escrow("Funded", undefined, 20n)),
    });
    const queryClient = makeQueryClient();

    const batchA = renderHook(() => useEscrows([1n]), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <EscrowProvider client={clientA} clientKey="contract-a" pollIntervalMs={0}>
            {children}
          </EscrowProvider>
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(batchA.result.current.isSuccess).toBe(true));

    const detailB = renderHook(() => useEscrow(1n), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <EscrowProvider client={clientB} clientKey="contract-b" pollIntervalMs={0}>
            {children}
          </EscrowProvider>
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(detailB.result.current.isSuccess).toBe(true));

    expect(clientB.getEscrow).toHaveBeenCalledWith(1n);
    expect(detailB.result.current.data?.amount).toBe(20n);
  });

  it("keeps one RPC call per interval under StrictMode when useEscrows and useEscrow coexist", async () => {
    const client = fakeClient({
      getEscrows: vi.fn(async (ids: readonly bigint[]) => {
        const map = new Map<bigint, Escrow | undefined>();
        for (const id of ids) map.set(id, escrow("Funded", undefined, 400n + id));
        return map;
      }),
    });
    const queryClient = makeQueryClient();
    const StrictWrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <EscrowProvider client={client} pollIntervalMs={30}>
            {children}
          </EscrowProvider>
        </QueryClientProvider>
      </StrictMode>
    );

    const { result } = renderHook(
      () => ({
        batch: useEscrows([1n, 2n]),
        detail: useEscrow(1n),
      }),
      { wrapper: StrictWrapper },
    );

    await waitFor(() => expect(client.getEscrows.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(client.getEscrow).not.toHaveBeenCalled();
    expect(result.current.detail.data?.amount).toBe(401n);
  });

  it("surfaces transient RPC errors and keeps polling until recovery", async () => {
    const client = fakeClient({
      getEscrows: vi
        .fn()
        .mockRejectedValueOnce(new Error("RPC temporarily unreachable"))
        .mockResolvedValueOnce(new Map<bigint, Escrow | undefined>([[1n, escrow("Released", undefined, 900n)]])),
    });

    const { result } = renderHook(() => useEscrows([1n]), {
      // Interval longer than waitFor's 50ms poll so the transient error state
      // is observed before the retry refetch resets status to pending.
      wrapper: wrapperFor(client, makeQueryClient(), 80),
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe("RPC temporarily unreachable");

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.get(1n)?.amount).toBe(900n);
    expect(client.getEscrows).toHaveBeenCalledTimes(2);
  });

  it("lets useEscrow keep polling when a co-mounted useEscrows disables polling", async () => {
    const client = fakeClient({
      getEscrows: vi.fn(async () => new Map<bigint, Escrow | undefined>([[1n, escrow("Funded")]])),
      getEscrow: vi.fn(async () => escrow("Funded")),
    });
    const queryClient = makeQueryClient();
    const wrapper = wrapperFor(client, queryClient, 5_000);

    const { result } = renderHook(
      () => ({
        batch: useEscrows([1n], { pollIntervalMs: 0 }),
        detail: useEscrow(1n, { pollIntervalMs: 25 }),
      }),
      { wrapper },
    );

    await waitFor(() => expect(result.current.batch.isSuccess).toBe(true));
    await waitFor(() => expect(client.getEscrow.mock.calls.length).toBeGreaterThanOrEqual(1));
    expect(client.getEscrows).toHaveBeenCalledTimes(1);
  });
});

describe("useSchedule", () => {
  const NOW = 1_000_000;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("derives remaining periods and the countdown on the ledger clock", async () => {
    // Ledger time 9_000 s, next due 10_000 s: 1000 s away, 9 of 12 periods left.
    const client = fakeClient();
    const { result } = renderHook(() => useSchedule(4n, { now: () => NOW, pollIntervalMs: 0 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.schedule).toBeDefined());
    expect(client.getSchedule).toHaveBeenCalledWith(4n);
    expect(result.current.remainingPeriods).toBe(9);
    expect(result.current.nextDueInMs).toBe(1_000_000);
    expect(result.current.state).toBe("waiting");
    expect(result.current.isFinished).toBe(false);
  });

  it("flips from waiting to due exactly at nextDue and stays due once overdue", async () => {
    const cases: Array<[bigint, number, "waiting" | "due"]> = [
      [9_999n, 1_000, "waiting"], // one second before
      [10_000n, 0, "due"], //        the boundary itself
      [10_001n, 0, "due"], //        one second late: floored at 0, not negative
      [50_000n, 0, "due"],
    ];
    for (const [closeTime, expectedMs, expectedState] of cases) {
      const client = fakeClient({ getLedgerTime: vi.fn(async () => ledgerAt(closeTime)) });
      const { result, unmount } = renderHook(() => useSchedule(4n, { now: () => NOW, pollIntervalMs: 0 }), { wrapper: wrapperFor(client) });
      await waitFor(() => expect(result.current.schedule).toBeDefined());
      expect([closeTime, result.current.nextDueInMs, result.current.state]).toEqual([closeTime, expectedMs, expectedState]);
      unmount();
    }
  });

  it("counts down with the local clock between polls", async () => {
    let now = NOW;
    const client = fakeClient();
    const { result, rerender } = renderHook(() => useSchedule(4n, { now: () => now, pollIntervalMs: 0 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.schedule).toBeDefined());
    expect(result.current.nextDueInMs).toBe(1_000_000);
    now += 400_000;
    rerender();
    expect(result.current.nextDueInMs).toBe(600_000);
  });

  it("reports a complete schedule as finished with no countdown, and stops polling", async () => {
    const client = fakeClient({ getSchedule: vi.fn(async () => recurring({ periodsFunded: 12 })) });
    const { result } = renderHook(() => useSchedule(4n, { now: () => NOW, pollIntervalMs: 10 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.schedule).toBeDefined());
    expect(result.current).toMatchObject({ remainingPeriods: 0, nextDueInMs: undefined, state: "complete", isFinished: true });
    await act(async () => { await sleep(80); });
    expect(client.getSchedule).toHaveBeenCalledTimes(1);
  });

  it("reports a cancelled schedule as finished even with periods left, and stops polling", async () => {
    const client = fakeClient({ getSchedule: vi.fn(async () => recurring({ cancelled: true })) });
    const { result } = renderHook(() => useSchedule(4n, { now: () => NOW, pollIntervalMs: 10 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.schedule).toBeDefined());
    expect(result.current).toMatchObject({ remainingPeriods: 0, nextDueInMs: undefined, state: "cancelled", isFinished: true });
    await act(async () => { await sleep(80); });
    expect(client.getSchedule).toHaveBeenCalledTimes(1);
  });

  it("keeps polling while the schedule is active, then stops once a poll sees it complete", async () => {
    let funded = 10;
    const client = fakeClient({ getSchedule: vi.fn(async () => recurring({ periodsFunded: funded })) });
    const { result } = renderHook(() => useSchedule(4n, { now: () => NOW, pollIntervalMs: 10 }), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(client.getSchedule.mock.calls.length).toBeGreaterThanOrEqual(3));
    funded = 12;
    await waitFor(() => expect(result.current.isFinished).toBe(true));
    const callsWhenFinished = client.getSchedule.mock.calls.length;
    await act(async () => { await sleep(80); });
    expect(client.getSchedule.mock.calls.length).toBe(callsWhenFinished);
  });

  it("does not fetch while disabled", async () => {
    const client = fakeClient();
    renderHook(() => useSchedule(4n, { enabled: false }), { wrapper: wrapperFor(client) });
    await act(async () => { await sleep(30); });
    expect(client.getSchedule).not.toHaveBeenCalled();
  });

  it("keeps schedule and escrow caches in separate key namespaces", () => {
    expect(escrowKeys.schedule("c", 4n)).toEqual(["docforum-escrow", "schedule", "c", "4"]);
    expect(escrowKeys.schedule("c", 4n).slice(0, 3)).toEqual(escrowKeys.schedules("c"));
    expect(escrowKeys.detail("c", 4n)).not.toEqual(escrowKeys.schedule("c", 4n));
  });
});

describe("useScheduleActions", () => {
  const signer = "GKEEPER";
  const setup = (client: ReturnType<typeof fakeClient>) => {
    const queryClient = makeQueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const hook = renderHook(() => useScheduleActions(signer), { wrapper: wrapperFor(client, queryClient) });
    return { ...hook, invalidate };
  };

  it("creates a schedule as the signer and invalidates every schedule query", async () => {
    const client = fakeClient();
    const { result, invalidate } = setup(client);
    const params = { payee, token: "CTOKEN", amount: 500_000n, conditionRef: "rent", releaser: "GRELEASER", periodSeconds: 604_800n, totalPeriods: 12, firstDue: 10_000n };
    let outcome: unknown;
    await act(async () => { outcome = await result.current.createSchedule(params); });
    expect(client.createSchedule).toHaveBeenCalledWith({ ...params, payer: signer });
    expect(outcome).toEqual({ status: "success", data: { scheduleId: 5n, txHash: "create-schedule-hash" } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: escrowKeys.schedules("default") });
  });

  it("funds the next period with the active signer as fee source and invalidates the schedule and escrows", async () => {
    const client = fakeClient();
    const { result, invalidate } = setup(client);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.fundNext(4n); });
    expect(client.fundNext).toHaveBeenCalledWith(4n, { source: signer });
    expect(outcome).toEqual({ status: "success", data: { escrowId: 21n, txHash: "fund-next-hash" } });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: escrowKeys.schedule("default", 4n) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: escrowKeys.all("default") });
  });

  it("surfaces ScheduleTooEarly as a precondition result, not a rejection, and invalidates nothing", async () => {
    const client = fakeClient({ fundNext: vi.fn(async () => { throw contractError("ScheduleTooEarly"); }) });
    const { result, invalidate } = setup(client);
    let outcome: unknown;
    await act(async () => { outcome = await result.current.fundNext(4n); });
    expect(outcome).toEqual({
      status: "precondition",
      error: {
        name: "EscrowPreconditionError",
        code: "ScheduleTooEarly",
        method: "fund_next",
        message: "Escrow contract rejected the call: ScheduleTooEarly",
      },
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each(["ScheduleComplete", "ScheduleCancelled"])("surfaces %s from fundNext as a precondition", async (name) => {
    const client = fakeClient({ fundNext: vi.fn(async () => { throw contractError(name); }) });
    const { result } = setup(client);
    let outcome: { status: string; error?: { code: string } } | undefined;
    await act(async () => { outcome = (await result.current.fundNext(4n)) as typeof outcome; });
    expect(outcome).toMatchObject({ status: "precondition", error: { code: name } });
  });

  it("cancels as the payer signer, invalidates that schedule, and surfaces a repeat cancel as a precondition", async () => {
    const client = fakeClient();
    const { result, invalidate } = setup(client);
    await act(async () => { await result.current.cancelSchedule(4n); });
    expect(client.cancelSchedule).toHaveBeenCalledWith({ scheduleId: 4n, payer: signer });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: escrowKeys.schedule("default", 4n) });

    client.cancelSchedule.mockRejectedValueOnce(contractError("ScheduleCancelled"));
    let again: unknown;
    await act(async () => { again = await result.current.cancelSchedule(4n); });
    expect(again).toMatchObject({ status: "precondition", error: { code: "ScheduleCancelled", method: "cancel_schedule" } });
  });

  it("keeps approveScheduleAllowance a separate step that invalidates nothing", async () => {
    const client = fakeClient();
    const { result, invalidate } = setup(client);
    const params = { token: "CTOKEN", amount: 6_000_000n, expirationLedger: 900_000 };
    let outcome: unknown;
    await act(async () => { outcome = await result.current.approveScheduleAllowance(params); });
    expect(client.approveScheduleAllowance).toHaveBeenCalledWith({ ...params, payer: signer });
    expect(outcome).toEqual({ status: "success", data: { txHash: "approve-hash" } });
    expect(client.createSchedule).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("resolves a wallet rejection as rejected and rethrows other failures", async () => {
    const rejecting = fakeClient({ fundNext: vi.fn(async () => { throw Object.assign(new Error("User rejected"), { code: -4 }); }) });
    const a = setup(rejecting);
    let outcome: unknown;
    await act(async () => { outcome = await a.result.current.fundNext(4n); });
    expect(outcome).toEqual({ status: "rejected" });

    const failing = fakeClient({ fundNext: vi.fn(async () => { throw new Error("rpc unreachable"); }) });
    const b = setup(failing);
    await act(async () => { await expect(b.result.current.fundNext(4n)).rejects.toThrow("rpc unreachable"); });
  });

  it("needs a signer for every action", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useScheduleActions(), { wrapper: wrapperFor(client) });
    await act(async () => { await expect(result.current.fundNext(4n)).rejects.toThrow(/needs a signer/); });
    expect(client.fundNext).not.toHaveBeenCalled();
  });
});

describe("useVesting and withdraw", () => {
  it("polls while Funded and claimable is below remaining total, then stops once fully vested", async () => {
    const snapshots: VestingInfo[] = [
      vesting({ vestedAmount: 250_000n, withdrawnAmount: 0n, claimableAmount: 250_000n }),
      vesting({ vestedAmount: 600_000n, withdrawnAmount: 0n, claimableAmount: 600_000n }),
      vesting({ vestedAmount: 1_000_000n, withdrawnAmount: 0n, claimableAmount: 1_000_000n }),
    ];
    const observed: bigint[] = [];
    let reads = 0;
    const client = fakeClient({
      getStatus: vi.fn(async () => "Funded" as EscrowStatus),
      getVesting: vi.fn(async () => {
        const next = snapshots[Math.min(reads++, snapshots.length - 1)];
        observed.push(next.claimableAmount);
        return next;
      }),
    });

    const { result } = renderHook(() => useVesting(7n, { pollIntervalMs: 25 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.data?.claimableAmount).toBe(1_000_000n));
    expect(observed).toEqual([250_000n, 600_000n, 1_000_000n]);

    const callsAfterFullyVested = client.getVesting.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(client.getVesting.mock.calls.length).toBe(callsAfterFullyVested);
  });

  it("stops polling when the stream settles", async () => {
    const client = fakeClient({
      getStatus: vi.fn(async () => "Refunded" as EscrowStatus),
      getVesting: vi.fn(async () =>
        vesting({ vestedAmount: 250_000n, withdrawnAmount: 0n, claimableAmount: 250_000n }),
      ),
    });

    const { result } = renderHook(() => useVesting(8n, { pollIntervalMs: 25 }), {
      wrapper: wrapperFor(client),
    });

    await waitFor(() => expect(result.current.data?.claimableAmount).toBe(250_000n));
    const callsAfterSettle = client.getVesting.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(client.getVesting.mock.calls.length).toBe(callsAfterSettle);
  });

  it("withdraw invalidates both the vesting and escrow queries on success", async () => {
    const queryClient = makeQueryClient();
    let withdrawn = 0n;
    const client = fakeClient({
      getStatus: vi.fn(async () => "Funded" as EscrowStatus),
      getVesting: vi.fn(async () =>
        vesting({
          vestedAmount: 500_000n,
          withdrawnAmount: withdrawn,
          claimableAmount: 500_000n - withdrawn,
        }),
      ),
      withdraw: vi.fn(async () => {
        withdrawn = 500_000n;
        return { amount: 500_000n, txHash: "withdraw-tx" };
      }),
    });
    const wrapper = wrapperFor(client, queryClient, 0);
    const signer = { publicKey: () => payee } as unknown as Parameters<typeof useEscrowActions>[0];

    const escrowHook = renderHook(() => useEscrow(11n, { pollIntervalMs: 0 }), { wrapper });
    const vestingHook = renderHook(() => useVesting(11n, { pollIntervalMs: 0 }), { wrapper });
    const actionsHook = renderHook(() => useEscrowActions(signer), { wrapper });

    await waitFor(() => expect(escrowHook.result.current.data?.status).toBe("Funded"));
    await waitFor(() => expect(vestingHook.result.current.data?.claimableAmount).toBe(500_000n));

    const statusCallsBefore = client.getStatus.mock.calls.length;
    const vestingCallsBefore = client.getVesting.mock.calls.length;

    let outcome: Awaited<ReturnType<typeof actionsHook.result.current.withdraw>> | undefined;
    await act(async () => {
      outcome = await actionsHook.result.current.withdraw(11n);
    });

    expect(outcome).toEqual({
      status: "success",
      data: { amount: 500_000n, txHash: "withdraw-tx" },
    });
    expect(client.withdraw).toHaveBeenCalledWith({ escrowId: 11n, payee: signer });

    await waitFor(() => expect(vestingHook.result.current.data?.claimableAmount).toBe(0n));
    expect(vestingHook.result.current.data?.withdrawnAmount).toBe(500_000n);
    expect(client.getStatus.mock.calls.length).toBeGreaterThan(statusCallsBefore);
    expect(client.getVesting.mock.calls.length).toBeGreaterThan(vestingCallsBefore);
  });

  it("reports NothingToWithdraw as a precondition result", async () => {
    const nothingToWithdraw = Object.assign(new Error("Escrow contract rejected the call: NothingToWithdraw"), {
      name: "ContractError",
      code: 50,
      contractError: "NothingToWithdraw",
    });
    const client = fakeClient({
      withdraw: vi.fn(async () => {
        throw nothingToWithdraw;
      }),
    });
    const signer = { publicKey: () => payee } as unknown as Parameters<typeof useEscrowActions>[0];

    const { result } = renderHook(() => useEscrowActions(signer), {
      wrapper: wrapperFor(client),
    });

    let outcome: Awaited<ReturnType<typeof result.current.withdraw>> | undefined;
    await act(async () => {
      outcome = await result.current.withdraw(12n);
    });

    expect(outcome).toEqual({
      status: "precondition",
      error: {
        name: "EscrowPreconditionError",
        code: "NothingToWithdraw",
        method: "withdraw",
        message: "Escrow contract rejected the call: NothingToWithdraw",
      },
    });
  });
});
