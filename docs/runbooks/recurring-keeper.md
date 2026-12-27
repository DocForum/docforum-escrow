# Runbook: Operating a recurring-schedule keeper

This runbook covers monitoring and funding recurring escrow schedules. The contract does not fund a period automatically; a keeper must call `fund_next` after each period becomes due.

Recurring funding is defined in [ADR 0015](../adr/0015-recurring-escrows-token-allowances.md) and threat-model [T26](../threat-model.md#t26--keeper-drains-a-schedule-beyond-the-payers-authorisation--high).

> **Network scope:** Use this runbook on testnet only until the Phase E4 security review is complete. The currently recorded testnet deployment predates recurring schedules. Deploy a testnet build that includes `create_schedule`, `get_schedule`, and `fund_next` before operating a schedule; check [testnet deployment records](../testnet-deployments.md). Do not use mainnet.

## Keeper authority and fees

`fund_next` is permissionless. A keeper needs no special contract permission, and the payer does not sign each funding call. The payer's SEP-41 token allowance authorizes the escrow contract to pull one period's amount. Another keeper or any other caller may fund a due period first, so re-read the schedule after each submission and treat its current state as authoritative.

The keeper account is the transaction source and pays the Stellar transaction and Soroban resource fees in native XLM. Keep the source account funded for those fees. The schedule allowance pays the period amount in the schedule's token; it does not pay the keeper's network fee. The keeper receives no payment through `fund_next` itself.

## Record schedule IDs and discover schedules

There is no contract method to list every schedule. Save each `scheduleId` returned by `createSchedule` in durable operator storage. Also monitor contract events so an independently created schedule can be discovered and the local ID registry can be rebuilt.

The contract publishes schedule events with topics `("schedule", "created", schedule_id)`, `("schedule", "funded", schedule_id)`, and `("schedule", "cancel", schedule_id)`. The current TypeScript SDK does not give these events a dedicated event type. `getEvents` returns them as `type: "unknown"`, with the decoded topic values in `event.topics`. Do not filter this scan by `escrowId` or `types`; schedule IDs are not escrow IDs and schedule events are currently unknown variants.

```ts
import { EscrowClient } from "@docforum/escrow-sdk";

declare const firstLedgerToScan: number;
declare function persistScheduleIds(ids: bigint[]): Promise<void>;
declare function persistEventCursor(cursor: string): Promise<void>;

const client = new EscrowClient({ contractId: "<TESTNET_CONTRACT_ID>" });
const page = await client.getEvents({ fromLedger: firstLedgerToScan });
const discoveredScheduleIds: bigint[] = [];

for (const event of page.events) {
  if (event.type !== "unknown" || event.topics[0] !== "schedule") continue;
  const [scope, action, rawId] = event.topics;
  if (scope !== "schedule" || action !== "created") continue;

  const scheduleId = typeof rawId === "bigint"
    ? rawId
    : typeof rawId === "number" && Number.isSafeInteger(rawId)
      ? BigInt(rawId)
      : undefined;
  if (scheduleId !== undefined) discoveredScheduleIds.push(scheduleId);
}

await persistScheduleIds(discoveredScheduleIds);
await persistEventCursor(page.nextCursor);
```

`firstLedgerToScan` must cover the schedule-creation period you need to recover. For subsequent pages, resume with `client.getEvents({ cursor })` and persist `nextCursor` only after processing the page. If the RPC reports an expired cursor, resume from a retained ledger range. If that event history is unavailable, recover IDs from your durable registry or creation records; the contract has no schedule-list view.

## Poll schedules against ledger time

Read each known ID with `getSchedule`. Compare `nextDue` with `getLedgerTime().closeTime` through `scheduleState`; do not use the keeper machine's wall clock. A period is due when the ledger timestamp is equal to or later than `nextDue`.

Set the polling interval from the service's lateness target and `period_seconds`. A practical starting point is no more than one quarter of `period_seconds`, capped at 60 seconds, subject to RPC limits. The SDK ledger-time helper caches reads for about five seconds, so polling more often does not guarantee a fresher ledger timestamp. If periods are shorter than 20 seconds, tune against observed ledger closes and your RPC limits instead of assuming wall-clock precision.

Use bounded concurrency for different schedules. Process each schedule sequentially. Events can wake the scanner, but `getSchedule` and ledger time decide whether a period is due.

```ts
import { EscrowClient, scheduleState, type EscrowSigner } from "@docforum/escrow-sdk";

async function fundIfDue(client: EscrowClient, scheduleId: bigint, keeper: EscrowSigner) {
  const schedule = await client.getSchedule(scheduleId);
  const ledger = await client.getLedgerTime();
  if (scheduleState(schedule, ledger.closeTime) !== "due") return;

  return client.fundNext(scheduleId, { source: keeper });
}
```

## Fund the payer's allowance

The payer must approve the escrow contract on the schedule's SEP-41 token. For one new schedule, the full allowance cap is `total_periods × amount`, in raw token units. It covers every planned period and limits total pulls to that amount.

An allowance is shared by a payer across schedules for the same token and escrow contract. A new `approve` replaces the old allowance; it does not add to it. When several schedules share the allowance, size the approval for the sum of each schedule's remaining periods multiplied by its per-period amount. The payer can revoke or reduce approval at any time.

The allowance also has an `expiration_ledger`. Set it far enough ahead to cover the last expected period, with margin for keeper delays, ledger-time variation, and RPC outages. The token's persistent-entry TTL limits how far ahead it can be set. Renew the approval before expiry when a schedule outlasts that limit. `scheduleAllowanceExpirationLedger` in the SDK estimates an expiration ledger; it is an estimate, not a substitute for renewal planning.

## Recover after downtime

A successful `fund_next` call funds exactly one period and advances `nextDue` by exactly one `period_seconds` from its previous value. It does not skip missed periods by advancing from the current time. After downtime, query the schedule again and make one call for each due period, checking state after every successful call. Stop when it is waiting, complete, or cancelled. Keep calls for one schedule sequential; another keeper may win a race and fund the next period first.

## Error handling

| Signal | Meaning | Action |
|---|---|---|
| `ScheduleTooEarlyError` | Ledger time is before `nextDue`. | Wait for the next poll. Do not retry in a tight loop. |
| `ScheduleCompleteError` | All periods were funded. | Stop polling and remove the schedule from the active queue. |
| `ScheduleCancelledError` | The payer cancelled the schedule. | Stop polling. Existing period escrows are unaffected. |
| `PausedError` | The deposit path is paused. | Back off. Check `isPaused` and resume attempts only after the contract is unpaused. |
| `AllowanceExhaustedError` or a token `transfer_from` failure | The approved amount may be too small or expired. A token transfer can also fail if the payer's token balance is exhausted. | Ask the payer to check token balance, remaining allowance, and `expiration_ledger`; renew approval as needed. Retry after the cause is fixed. |
| `NotFoundError` | The schedule ID is unknown or its record is unavailable. | Stop retrying that ID and reconcile it against the durable ID registry and creation records. |

`AllowanceExhaustedError` is the SDK's typed contract error for an allowance below one period's amount or an expired allowance. A token-originated balance failure may surface as the token's transaction error instead, so inspect the underlying error rather than assuming every transfer failure has that typed class. The SDK does not automatically retry these contract errors.

## Alert on overdue schedules

For an active schedule with periods remaining, calculate `lagSeconds = max(0, ledger.closeTime - schedule.nextDue)`. Alert when `lagSeconds` exceeds the operator's configured lateness objective. Include the schedule ID, `nextDue`, ledger close time, `periodsFunded`, `totalPeriods`, and the latest successful funding time in the alert.

Check `isPaused` when evaluating lag. Report a pause separately and suppress normal keeper-lag paging while funding is intentionally blocked; resume lag alerts after unpause. Alert separately on repeated RPC failures, expired event cursors, allowance or balance failures, and a schedule that remains due without a successful `fundNext` transaction.
