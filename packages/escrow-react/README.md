# @docforum/escrow-react

React hooks for [`@docforum/escrow-sdk`](../../sdk) — escrow state, actions,
live events and a refund deadline countdown. **Hooks only**: no components, no
styling, no contract logic.

```bash
npm install @docforum/escrow-react @docforum/escrow-sdk @tanstack/react-query react
```

`@docforum/escrow-sdk` is an **optional peer**: the hooks import only its types
(the client is injected, so there is no runtime SDK import), but you will
normally install it to create that client. When working inside this repo,
build the SDK once before `npm run typecheck`/`npm run build` so TypeScript can
resolve its declarations:

```bash
cd ../../sdk && npm ci && npm run build
```

## Setup

The hooks use [TanStack Query](https://tanstack.com/query) (React Query v5), so
mount them inside your existing `QueryClientProvider`. `EscrowProvider` only
supplies the client — it renders no DOM.

```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EscrowClient } from "@docforum/escrow-sdk";
import { EscrowProvider } from "@docforum/escrow-react";

const queryClient = new QueryClient();
const client = new EscrowClient({ contractId });

export function Root() {
  return (
    <QueryClientProvider client={queryClient}>
      <EscrowProvider client={client} clientKey={contractId}>
        <App />
      </EscrowProvider>
    </QueryClientProvider>
  );
}
```

## `useEscrow(id)`

Fetches `getEscrow(id)` and polls while the escrow is still settling. Polling
**stops automatically** when the status is terminal — `Released`, `Refunded`
or `Cancelled` (payer withdrawal before acceptance) — and an escrow that is
already terminal is never polled. Pass `pollIntervalMs={0}` to disable polling
entirely.

When a previously fetched escrow settles and the contract reclaims its full
record (ADR 0013), `getEscrow(id)` rejects with `NotFoundError` /
`NotFundedError`. `useEscrow` falls back to `getStatus(id)` and, once a
terminal status is returned, resolves to the last known snapshot with that
updated terminal `status` and stops polling. An id that has never been seen
still surfaces `NotFoundError`.

```tsx
const { data: escrow, isPending, error } = useEscrow(escrowId);
```

## `useEscrows(ids)`

Fetches many escrows in one batched `client.getEscrows(ids)` call (backed by
Soroban RPC `getLedgerEntries`) and shares the results with the per-escrow
cache.

```tsx
const { data: escrows, statuses, isPending, error } = useEscrows(escrowIds);
```

- **Order-independent cache key, input-ordered result:** `ids` are
  deduplicated and numerically sorted for `escrowKeys.batch(clientKey, ids)`,
  so `[2n, 1n]` and `[1n, 2n]` hit the same cache entry while each caller's
  returned `Map<bigint, Escrow | undefined>` preserves its own input order.
- **Shared detail cache:** every defined escrow is seeded into
  `escrowKeys.detail(clientKey, id)`. A `useEscrow(id)` mounted elsewhere on
  the page reads from that cache and defers polling while `useEscrows` is
  actively polling the same id, keeping the page to one RPC call per interval.
- **Polling and reclaimed escrows:** polls only while at least one escrow in
  the set is non-terminal (`Funded`). Entries that come back `undefined` from
  `getEscrows` are resolved via `client.getStatus(id)` so settled escrows
  reclaimed on-chain (ADR 0013) expose their terminal status in `statuses`,
  update any previously seeded detail cache entry, and stop polling once the
  whole set is terminal. Unknown ids (`NotFoundError`) resolve to `undefined`
  status without failing the batch.
- **Empty lists and batch size limit:** an empty `ids` list returns an empty
  `Map` without calling `getEscrows` or polling. Lists longer than
  `MAX_ESCROWS_BATCH_SIZE` (`200`, matching `@docforum/escrow-sdk`'s
  `getLedgerEntries` per-call limit) are chunked automatically.

## `useEscrowActions(signer)`

```tsx
const {
  release,
  refund,
  createEscrow,
  accept,
  cancel,
  topUp,
  contribute,
  claimRefund,
  transferPayee,
  extendRefundAfter,
  prepareExtendRefundAfter,
  signExtendRefundAfter,
  submitExtendRefundAfter,
  withdraw,
  isPending,
  error,
} = useEscrowActions(signer);

const result = await release(escrowId);
if (result.status === "rejected") {
  // The user closed the wallet prompt — not an error.
}
if (result.status === "precondition") {
  // The SDK refused before submitting; branch on result.error.code.
  console.log(result.error.code); // e.g. "AlreadyAccepted", "NotFunded"
}
```

- Creates use the signer as `payer`; release/refund/top-up use it as `caller`
  or `payer`.
- `accept` uses the signer as the escrow's **payee**; `cancel` uses it as the
  **payer**; `topUp(escrowId, amount)` adds funds as the original payer.
  `contribute(escrowId, amount)` funds a pooled escrow as the payer and
  `claimRefund(escrowId)` pulls the signer's own contribution back from a
  failed pool. `withdraw(escrowId)` withdraws vested funds from a streamed
  escrow as the **payee** and reports `NothingToWithdraw` as a
  `{ status: "precondition" }` result.
- `releaseWithApprovals` / `refundWithApprovals` default to `[signer]`.
- `transferPayee(escrowId, newPayee)` moves the payout address as the
  current payee. The new payee must not be the payer or the contract id; the
  SDK refuses that as `{ status: "precondition" }` with code
  `InvalidNewPayee`.
- `extendRefundAfter(escrowId, newDeadline)` moves a refund deadline later
  when one local signer holds both the payer and releaser roles. A missing,
  passed or earlier deadline is refused as `{ status: "precondition" }` with
  code `InvalidRefundExtension`.
- When the payer and releaser are different parties, extend the deadline with
  the prepared multi-party flow. The hook keeps no second-party signature in
  React state; the prepared call is portable JSON:

  ```tsx
  // Payer: prepare, then hand the result to the releaser.
  const prepared = await payerActions.prepareExtendRefundAfter(escrowId, newDeadline, {
    releaser: releaserAddress,
  });
  // Releaser: sign only its auth entry and return the updated prepared call.
  const signed = await releaserActions.signExtendRefundAfter(prepared.data);
  // Payer: submit and refresh the escrow detail.
  await payerActions.submitExtendRefundAfter(signed.data, escrowId);
  ```

  `prepareExtendRefundAfter` defaults `payer` to the hook signer's address,
  `releaser` to `payer`, and `source` to the payer. A successful
  `submitExtendRefundAfter` invalidates the escrow detail (or every escrow
  query when `escrowId` is omitted).
- A successful call invalidates the matching query (`useEscrow`'s detail
  entry, plus `usePooledEscrow`, `useContribution` and `useVesting` because
  they share the `detail` key prefix), so status, phase, vesting and timeline
  update without extra wiring.
- A wallet rejection resolves as `{ status: "rejected" }`. A client-side
  `EscrowPreconditionError` resolves as
  `{ status: "precondition", error: { name, code, method, message } }`, so a
  predictable refusal is typed state rather than an exception. Every other
  failure rejects and is available as `error`.
- `signer` is a `Keypair` or any SEP-43 `Signer` — including
  `WalletsKitSigner` from `@docforum/escrow-sdk/signers/wallets-kit`.

## `usePooledEscrow(id)` and `useContribution(id, address)`

A pooled escrow funds one agreement from many payers. `usePooledEscrow` reads
the escrow record together with its funding config (`getEscrow` +
`getPooled`) and derives the funding phase; it polls until the phase is
settled.

```tsx
const { phase, escrow, pooled, isSettled, isPending } = usePooledEscrow(escrowId);
const { data: myContribution } = useContribution(escrowId, address);
```

### Phase semantics

A failed round stays `Funded` on-chain, so **status alone cannot drive
polling**. The phase is derived with the contract's boundary rules:

| Phase      | Meaning                                                                 |
| ---------- | ----------------------------------------------------------------------- |
| `open`     | `amount < fundingTarget` and ledger time is before `fundingDeadline`.   |
| `funded`   | `amount >= fundingTarget`; the releaser may release at any time, deadline or not. |
| `failed`   | The deadline passed below the target (contributions frozen, `claimRefund` open forever), or the round already closed as `Refunded`/`Cancelled`. |
| `released` | The escrow settled as `Released`; the payout is final.                  |

`isSettled` is true for `failed` and `released`, and **polling stops there**.
`fundingDeadline` is a ledger timestamp: pass `now: () => latestLedgerCloseTime`
for a phase that matches the contract, or accept local-clock drift (the
default). `pollIntervalMs={0}` disables polling.

`useContribution` returns the signer's recorded total (`{ amount, refunded }`)
or `undefined` when the address never contributed. It is held while the
address is empty, does not poll, and is invalidated by `contribute` /
`claimRefund`.

## `useVesting(id)`

Reads on-chain vesting state (`getVesting`) for a streamed escrow and polls at
the provider interval while the stream is `Funded` and `claimableAmount` is
below the remaining unwithdrawn total (`totalAmount - withdrawnAmount`).

```tsx
const { data: vesting, isPending } = useVesting(escrowId);
const { withdraw } = useEscrowActions(payeeSigner);

const result = await withdraw(escrowId);
if (result.status === "precondition" && result.error.code === "NothingToWithdraw") {
  // Nothing vested since the last withdrawal.
}
```

- Claimable grows with **ledger time**, not wall-clock, so the hook polls the
  contract rather than computing vesting client-side.
- Polling stops automatically once `claimableAmount >= totalAmount - withdrawnAmount`
  or the escrow settles (`Released`, `Refunded`, `Cancelled`). Pass
  `pollIntervalMs={0}` to disable polling.
- Requires `@docforum/escrow-sdk` `>=0.9.0` (where `getVesting` and `withdraw`
  were added).

## `useEscrowEvents({ escrowId?, types?, cursor? })`

A live activity feed backed by `client.subscribe`, with subscription lifecycle
management and bounded memory.

```tsx
const { events, cursor, error, cursorExpired, subscribed, clear } = useEscrowEvents({
  escrowId,
  types: ["created", "released", "refunded", "cancelled"],
  cursor: savedCursor, // resume where you stopped
  maxEvents: 50,       // keep the 50 most recent (default 100)
});

localStorage.setItem("escrow-cursor", cursor ?? "");
```

- Starts one subscription per client/filter/cursor/interval and stops it on
  unmount or when any of those change. React StrictMode's mount → unmount →
  mount leaves **exactly one** live subscription.
- `events` is oldest-first and capped at `maxEvents`; `cursor` is the last
  delivered event's cursor, ready to persist and resume from.
- Each event invalidates the matching `useEscrow`/`usePooledEscrow` query for
  the escrow it names, so details stay in sync with the feed.
- An expired cursor (`EventCursorExpiredError`) surfaces as `error` /
  `cursorExpired` state, never a thrown render error. Resume without `cursor`
  to start from the latest ledger.
- `subscribed` reflects whether a subscription is running; `clear()` empties
  the buffer without touching the subscription.

## `useSettlementCheck(escrowId, { action, caller })`

Explains whether `release` or `refund` would succeed before signing, using the
SDK's `canRelease`/`canRefund` preflight and fresh escrow state.

```tsx
const release = useSettlementCheck(escrowId, { action: "release", caller });
const refund = useSettlementCheck(escrowId, { action: "refund", caller });

<button disabled={!release.data?.ok}>Release</button>
{!release.data?.ok && release.data?.reason && <span>{release.data.reason}</span>}
```

- The check is advisory: the contract still decides.
- The query is held when `caller` is missing and polls while the escrow is
  `Funded`, stopping once the escrow reaches a terminal status.
- It refetches when the escrow query updates (for example after acceptance).

## `useSchedule(scheduleId)` and `useScheduleActions(signer)`

Recurring schedules (`createSchedule`, `fundNext`, `cancelSchedule`,
`approveScheduleAllowance` in the SDK) get a query hook and an actions hook.

```tsx
const { schedule, remainingPeriods, nextDueInMs, state } = useSchedule(scheduleId);
// "3 of 12 periods funded, next due in 2 days"
```

`useSchedule` returns the React Query result plus the stored `RecurringSchedule`
and three derived fields:

- `remainingPeriods`: periods not yet funded (`0` once cancelled or complete);
- `nextDueInMs`: milliseconds until the next period is due, floored at `0`
  (`0` means due now; `undefined` once cancelled or complete);
- `state`: `due`, `waiting`, `complete` or `cancelled` (the SDK's
  `scheduleState`), and `isFinished` for the last two.

The countdown uses **ledger time**, the clock `fund_next` compares against, not
the browser clock: each poll reads `getLedgerTime()` with the schedule and the
countdown between polls advances from that reading. It is advisory; the contract
decides, and a due period can still fail on the payer's allowance or balance.
The hook polls every `pollIntervalMs` (the provider's default, `0` disables) and
**stops once the schedule is cancelled or complete**.

```tsx
const { createSchedule, approveScheduleAllowance, fundNext, cancelSchedule } =
  useScheduleActions(signer);

await approveScheduleAllowance({ token, amount, expirationLedger }); // its own step
await createSchedule({ payee, token, amount, conditionRef, releaser, periodSeconds, totalPeriods, firstDue });

// Keeper screen: permissionless, the signer only pays the fee.
const result = await fundNext(scheduleId);
if (result.status === "precondition" && result.error.code === "ScheduleTooEarly") {
  // not due yet: show nextDueInMs instead of an error
}
```

- `createSchedule` and `cancelSchedule` sign as the payer (the hook signer);
  `fundNext` uses the signer as the fee `source`.
- `approveScheduleAllowance` is a token call and stays a separate action so a UI
  can show it as its own step; it changes no schedule state.
- The contract refusing `fund_next` or `cancel_schedule` with `ScheduleTooEarly`,
  `ScheduleComplete` or `ScheduleCancelled` resolves as
  `{ status: "precondition", error }` with that `code` (like the escrow
  preconditions); a rejected wallet prompt resolves as `{ status: "rejected" }`.
- On success the schedule query is invalidated (`createSchedule` invalidates
  every schedule; `fundNext` also refreshes escrow queries because it creates a
  period escrow). Schedule keys (`escrowKeys.schedule` / `escrowKeys.schedules`)
  live in their own namespace, so escrow invalidations never touch them.

`EscrowClientLike` now also requires `getSchedule`, `getLedgerTime`,
`createSchedule`, `fundNext`, `cancelSchedule` and `approveScheduleAllowance`
(all on `EscrowClient`); a hand-written client needs them to type-check.

## `useEscrowTimeline(escrow)`

```tsx
const { data } = useEscrow(escrowId);
const { remainingMs, expired, isTerminal } = useEscrowTimeline(data, {
  ledgerTimeOffsetMs: latestLedgerCloseTimeMs - Date.now(),
});
```

### Ledger time vs local time

`refundAfter` is a **ledger timestamp** (unix seconds from Stellar's ledger
close time). The contract compares it to ledger time, not your machine's
clock, so a client-side countdown is advisory:

- Local clock drift can make the countdown disagree with the contract by
  seconds or minutes.
- The countdown reaching zero does **not** authorize a refund by itself; the
  contract still decides. Anyone may refund after the deadline, and only back
  to the payer.
- Pass `ledgerTimeOffsetMs` (ledger close time minus local time) to align the
  display. Without it, the hook assumes the local clock.

The timer stops when the deadline passes or the escrow becomes terminal
(`Released`, `Refunded`, `Cancelled`). The hook fetches nothing itself.

## Notes

- Bigints stay bigints; `refundAfter` is converted to milliseconds only for
  display arithmetic.
- All caching is standard React Query: use `escrowKeys` with
  `queryClient.invalidateQueries` / `setQueryData` if you need manual control.
  Keys for one escrow share the `detail` prefix (`detail`, `pooled`,
  `contribution`, `contributions`), so invalidating `detail` refreshes every
  view of that escrow; batch queries use `escrowKeys.batch` under the
  `escrowKeys.batches` prefix.
- `EscrowClientLike.subscribe` is optional: the query and action hooks work
  with any partial client, and only `useEscrowEvents` needs `subscribe`.
- `0.2.0` adds `useEscrows(ids, options)`, `MAX_ESCROWS_BATCH_SIZE`,
  `escrowKeys.batch` / `escrowKeys.batches`, `isNotFoundError`, and requires
  `getEscrows` on `EscrowClientLike`.
- Testnet only, consistent with the SDK and `ARCHITECTURE_ESSENTIALS.md`.
- Version 0.2.0 adds `transferPayee`, `extendRefundAfter` and the prepared
  `extendRefundAfter` flow (`prepareExtendRefundAfter`, `signExtendRefundAfter`,
  `submitExtendRefundAfter`). No breaking changes.
