import { scValToNative } from "@stellar/stellar-sdk";
import type { SorobanEvent } from "@subql/types-stellar";
import { Escrow, EscrowEvent, RecurringSchedule, SchedulePeriod } from "../entities";

/** Lifecycle snapshots: topics are `("ESCROW", action, escrow_id)`. */
const SNAPSHOT_ACTIONS = new Set(["created", "released", "refunded", "cancelled"]);

/**
 * Events that change one field of an escrow without publishing a snapshot.
 * Their topics are `(action, escrow_id)` (issue #346).
 */
type PartialAction = "pay_xfer" | "rotate" | "top_up" | "accepted" | "contrib" | "claimed";
const PARTIAL_ACTIONS = new Set<string>([
  "pay_xfer",
  "rotate",
  "top_up",
  "accepted",
  "contrib",
  "claimed",
]);

const ESCROW_TOPIC_NAMESPACE = "ESCROW";

/**
 * Recurring schedule events: topics are `("schedule", action, schedule_id)`
 * (contracts/escrow/src/recurring.rs, issue #594).
 */
const SCHEDULE_TOPIC_NAMESPACE = "schedule";
type ScheduleAction = "created" | "funded" | "cancel";
const SCHEDULE_ACTIONS = new Set<string>(["created", "funded", "cancel"]);

/**
 * Index one contract event. Lifecycle snapshots rewrite the stored escrow;
 * the narrower settlement/administration events update only the field they
 * carry; recurring schedule events maintain RecurringSchedule. Unknown topics,
 * malformed payloads and events for escrows this indexer never saw (created
 * before its start ledger) are ignored, never fatal.
 */
export async function handleEscrowEvent(event: SorobanEvent): Promise<void> {
  if (event.type !== "contract" || !event.contractId || event.topic.length < 2) return;

  const topics = event.topic.map((topic) => scValToNative(topic));
  const [first, second, third] = topics;

  if (first === ESCROW_TOPIC_NAMESPACE && typeof second === "string" && SNAPSHOT_ACTIONS.has(second)) {
    await applySnapshot(event, second, third);
    return;
  }
  if (first === SCHEDULE_TOPIC_NAMESPACE && typeof second === "string" && SCHEDULE_ACTIONS.has(second)) {
    await applySchedule(event, second as ScheduleAction, third);
    return;
  }
  if (typeof first === "string" && PARTIAL_ACTIONS.has(first)) {
    await applyPartial(event, first as PartialAction, second);
  }
}

/**
 * The fields common to every `ESCROW` snapshot shape, decoded but not yet
 * validated into the entity's types.
 */
interface DecodedSnapshot {
  payer: unknown;
  payee: unknown;
  token: unknown;
  amount: unknown;
  conditionRef: string;
  releasers: string[];
  threshold: unknown;
  refundAfter: unknown;
  notifyPayee: boolean;
  requiresAcceptance: boolean;
  acceptedAt: unknown;
  status: string;
  feeRecipient: unknown;
  feeBps: unknown;
  // These three are absent from the legacy payload, where they are left as
  // `undefined` so a snapshot never clears a value it cannot speak to.
  payees: string[] | undefined;
  refundTo: unknown;
  releaseNotBefore: unknown;
}

const ESCROW_STATUSES = new Set(["Funded", "Released", "Refunded", "Cancelled"]);

/**
 * Normalizes a decoded `EscrowStatus`. The contract encodes a unit enum variant
 * as a symbol, which `scValToNative` renders as a string; some SDK versions
 * instead render it as a one-element array (`["Funded"]`) or a `{ tag }`
 * object, so accept all three.
 */
function asStatusString(value: unknown): string | undefined {
  const candidate = Array.isArray(value)
    ? value[0]
    : value !== null && typeof value === "object" && "tag" in value
      ? (value as { tag: unknown }).tag
      : value;
  return typeof candidate === "string" && ESCROW_STATUSES.has(candidate) ? candidate : undefined;
}

/**
 * Decodes the current `EscrowStateEvent` map, keyed by field name (issue #291).
 * Returns null when a required field is missing or mistyped.
 */
function decodeSnapshotMap(map: Record<string, unknown>): DecodedSnapshot | null {
  const conditionRef = map.condition_ref;
  const status = asStatusString(map.status);
  const notifyPayee = map.notify_payee;
  const requiresAcceptance = map.requires_acceptance;
  const releasers = map.releasers;
  if (
    typeof conditionRef !== "string" ||
    status === undefined ||
    typeof notifyPayee !== "boolean" ||
    typeof requiresAcceptance !== "boolean" ||
    !Array.isArray(releasers)
  ) {
    return null;
  }
  return {
    payer: map.payer,
    payee: map.payee,
    token: map.token,
    amount: map.amount,
    conditionRef,
    releasers: releasers.map(String),
    threshold: map.threshold,
    refundAfter: map.refund_after,
    notifyPayee,
    requiresAcceptance,
    acceptedAt: map.accepted_at,
    status,
    feeRecipient: map.fee_recipient,
    feeBps: map.fee_bps,
    payees: Array.isArray(map.payees) ? map.payees.map(String) : [],
    refundTo: map.refund_to,
    releaseNotBefore: map.release_not_before,
  };
}

/**
 * Decodes a legacy positional `ESCROW` snapshot. It has 13 fields since the
 * optional protocol fee was appended as one nested `(recipient, bps)` pair
 * (docs/adr/0010); older 12-field events are still indexed fee-free. Returns
 * null when the array is neither length or a field is mistyped.
 */
function decodeSnapshotArray(raw: unknown[]): DecodedSnapshot | null {
  if (raw.length !== 12 && raw.length !== 13) return null;
  const [payer, payee, token, amount, conditionRef, rawReleasers, threshold, refundAfter, notifyPayee, requiresAcceptance, acceptedAt, rawStatus, rawFee] = raw;
  const [feeRecipient, feeBps] = Array.isArray(rawFee) ? rawFee : [null, null];
  const status = asStatusString(rawStatus);
  if (typeof conditionRef !== "string" || status === undefined || typeof notifyPayee !== "boolean" || typeof requiresAcceptance !== "boolean" || !Array.isArray(rawReleasers)) return null;
  return {
    payer,
    payee,
    token,
    amount,
    conditionRef,
    releasers: rawReleasers.map(String),
    threshold,
    refundAfter,
    notifyPayee,
    requiresAcceptance,
    acceptedAt,
    status,
    feeRecipient,
    feeBps,
    // The pre-#291 payload carried neither a split payee list, a refund
    // destination nor a release window, so they stay undefined.
    payees: undefined,
    refundTo: undefined,
    releaseNotBefore: undefined,
  };
}

/** Applies an `ESCROW` snapshot: the current map payload or a legacy array. */
async function applySnapshot(event: SorobanEvent, action: string, rawId: unknown): Promise<void> {
  const escrowId = toBigInt(rawId);
  if (escrowId === undefined) return;

  const native = scValToNative(event.value);
  const snapshot = Array.isArray(native)
    ? decodeSnapshotArray(native)
    : native !== null && typeof native === "object"
      ? decodeSnapshotMap(native as Record<string, unknown>)
      : null;
  if (snapshot === null) return;

  const ledger = eventLedger(event);
  if (ledger === null) return;
  const amount = toBigInt(snapshot.amount) ?? 0n;
  const threshold = toBigInt(snapshot.threshold) ?? 0n;

  const existing = await Escrow.get(escrowId.toString());
  const record =
    existing ??
    // The generated entity constructor takes every non-nullable field, so seed
    // it with this snapshot and then apply the nullable ones below.
    new Escrow(escrowId.toString(), escrowId, String(snapshot.payer), String(snapshot.payee), String(snapshot.token), amount, snapshot.conditionRef, snapshot.releasers, threshold, snapshot.notifyPayee, snapshot.requiresAcceptance, snapshot.status, ledger);
  if (!existing) {
    // A schedule's `funded` event may have been processed before this period
    // escrow's first snapshot; it left the link behind in SchedulePeriod. A
    // stored record keeps whatever scheduleId it already has: snapshots never
    // carry one, so they never clear it.
    const period = await SchedulePeriod.get(escrowId.toString());
    if (period) record.scheduleId = period.scheduleId;
  }
  record.escrowId = escrowId;
  record.payer = String(snapshot.payer);
  record.payee = String(snapshot.payee);
  record.token = String(snapshot.token);
  record.amount = amount;
  record.conditionRef = snapshot.conditionRef;
  record.releasers = snapshot.releasers;
  record.threshold = threshold;
  record.refundAfter = snapshot.refundAfter == null ? undefined : toBigInt(snapshot.refundAfter);
  record.notifyPayee = snapshot.notifyPayee;
  record.requiresAcceptance = snapshot.requiresAcceptance;
  record.acceptedAt = snapshot.acceptedAt == null ? undefined : toBigInt(snapshot.acceptedAt);
  record.feeRecipient = snapshot.feeRecipient == null ? undefined : String(snapshot.feeRecipient);
  record.feeBps = snapshot.feeBps == null ? undefined : toBigInt(snapshot.feeBps);
  // Absent from the legacy array, so left untouched there. A present but empty
  // `payees` means "not a split escrow", which is stored as unset.
  if (snapshot.refundTo !== undefined) {
    record.refundTo = snapshot.refundTo == null ? undefined : String(snapshot.refundTo);
  }
  if (snapshot.releaseNotBefore !== undefined) {
    record.releaseNotBefore = snapshot.releaseNotBefore == null ? undefined : toBigInt(snapshot.releaseNotBefore);
  }
  if (snapshot.payees !== undefined) {
    record.payees = snapshot.payees.length > 0 ? snapshot.payees : undefined;
  }
  record.status = snapshot.status;
  record.updatedLedger = ledger;
  await record.save();

  await recordEvent(event, escrowId, action, ledger);
}

/**
 * Applies a non-lifecycle event to an escrow this indexer already has. Only the
 * field(s) the event carries are touched; `status`, the parties, the releaser
 * set and the other fields stay as the last snapshot left them.
 */
async function applyPartial(event: SorobanEvent, action: PartialAction, rawId: unknown): Promise<void> {
  const escrowId = toBigInt(rawId);
  if (escrowId === undefined) return;

  const ledger = eventLedger(event);
  if (ledger === null) return;

  const record = await Escrow.get(escrowId.toString());
  // Escrows created before the indexer's start ledger were never snapshotted.
  // Their partial events cannot be applied to a record that does not exist.
  if (!record) return;

  // Ordering guard: SubQuery delivers events in chain order, but a replayed or
  // out-of-order older event must never overwrite fields a newer snapshot (or
  // newer partial event) already set.
  if (ledger >= record.updatedLedger) {
    const raw = scValToNative(event.value);
    const values = Array.isArray(raw) ? raw : [];
    const applied = applyPartialFields(action, values, record);
    if (!applied) return;
    record.updatedLedger = ledger;
    await record.save();
  }

  await recordEvent(event, escrowId, action, ledger);
}

/** Applies one event's fields; returns false when the payload is malformed. */
function applyPartialFields(action: PartialAction, values: unknown[], record: Escrow): boolean {
  switch (action) {
    case "pay_xfer": {
      if (values.length < 2) return false;
      const [, newPayee] = values;
      if (newPayee == null) return false;
      record.payee = String(newPayee);
      return true;
    }
    case "rotate": {
      if (values.length < 2) return false;
      const [oldReleaser, newReleaser] = values;
      if (oldReleaser == null || newReleaser == null) return false;
      record.releasers = rotateReleaser(record.releasers ?? [], String(oldReleaser), String(newReleaser));
      return true;
    }
    case "top_up": {
      if (values.length < 2) return false;
      const updatedAmount = toBigInt(values[1]);
      if (updatedAmount === undefined) return false;
      record.amount = updatedAmount;
      return true;
    }
    case "accepted": {
      if (values.length < 2) return false;
      const acceptedAt = toBigInt(values[1]);
      if (acceptedAt === undefined) return false;
      record.acceptedAt = acceptedAt;
      return true;
    }
    case "contrib": {
      if (values.length < 3) return false;
      const funded = toBigInt(values[2]);
      if (funded === undefined) return false;
      // `contribute` accumulates into the pooled escrow's amount and emits the
      // new funded total, not the delta.
      record.amount = funded;
      return true;
    }
    case "claimed": {
      if (values.length < 2) return false;
      const refundAmount = toBigInt(values[1]);
      if (refundAmount === undefined) return false;
      // `claim_refund` pays a contributor out of the pooled total and emits the
      // amount refunded, so the escrow's remaining amount shrinks by it.
      const remaining = (record.amount ?? 0n) - refundAmount;
      record.amount = remaining > 0n ? remaining : 0n;
      return true;
    }
  }
}

/** Replaces one releaser in place, keeping the set's order and uniqueness. */
function rotateReleaser(releasers: string[], oldReleaser: string, newReleaser: string): string[] {
  const index = releasers.indexOf(oldReleaser);
  if (index === -1) {
    return releasers.includes(newReleaser) ? releasers : [...releasers, newReleaser];
  }
  const next = [...releasers];
  next[index] = newReleaser;
  return next.filter((releaser, position) => next.indexOf(releaser) === position);
}

/**
 * Applies a recurring schedule event. `created` stores the schedule, `funded`
 * advances it and links the new period escrow, `cancel` marks it cancelled.
 * Malformed payloads, and `funded`/`cancel` for a schedule created before the
 * start ledger, leave the schedule untouched; a `funded` period escrow is
 * still linked, because that escrow is new and its snapshot is indexed.
 */
async function applySchedule(event: SorobanEvent, action: ScheduleAction, rawId: unknown): Promise<void> {
  const scheduleId = toBigInt(rawId);
  if (scheduleId === undefined) return;

  const ledger = eventLedger(event);
  if (ledger === null) return;

  const raw = scValToNative(event.value);
  if (!Array.isArray(raw)) return;

  switch (action) {
    case "created":
      await applyScheduleCreated(scheduleId, raw, ledger);
      return;
    case "funded":
      await applyScheduleFunded(scheduleId, raw, ledger);
      return;
    case "cancel":
      await applyScheduleCancel(scheduleId, raw, ledger);
      return;
  }
}

/** `created`: `(payer, payee, token, amount, period_seconds, total_periods, first_due)`. */
async function applyScheduleCreated(scheduleId: bigint, values: unknown[], ledger: bigint): Promise<void> {
  if (values.length !== 7) return;
  const [payer, payee, token, rawAmount, rawPeriodSeconds, rawTotalPeriods, rawFirstDue] = values;
  const amount = toBigInt(rawAmount);
  const periodSeconds = toBigInt(rawPeriodSeconds);
  const totalPeriods = toBigInt(rawTotalPeriods);
  const firstDue = toBigInt(rawFirstDue);
  if (payer == null || payee == null || token == null) return;
  if (amount === undefined || periodSeconds === undefined || totalPeriods === undefined || firstDue === undefined) return;

  // A replayed `created` must not rewind a schedule that later events have
  // already advanced or cancelled. Its terms never change on-chain, so a
  // stored schedule is left as it is.
  if (await RecurringSchedule.get(scheduleId.toString())) return;

  await new RecurringSchedule(
    scheduleId.toString(),
    scheduleId,
    String(payer),
    String(payee),
    String(token),
    amount,
    periodSeconds,
    totalPeriods,
    0n,
    firstDue,
    false,
    ledger,
  ).save();
}

/** `funded`: `(escrow_id, periods_funded, next_due)`. */
async function applyScheduleFunded(scheduleId: bigint, values: unknown[], ledger: bigint): Promise<void> {
  if (values.length !== 3) return;
  const escrowId = toBigInt(values[0]);
  const periodsFunded = toBigInt(values[1]);
  const nextDue = toBigInt(values[2]);
  if (escrowId === undefined || periodsFunded === undefined || nextDue === undefined) return;

  // The link is stored by escrow id so the period escrow's `created` snapshot
  // finds it if that snapshot is processed after this event.
  await new SchedulePeriod(escrowId.toString(), escrowId, scheduleId, periodsFunded, ledger).save();

  // If the snapshot was processed first, link the stored escrow now. Only the
  // link changes, so updatedLedger stays the snapshot's.
  const escrow = await Escrow.get(escrowId.toString());
  if (escrow && escrow.scheduleId !== scheduleId) {
    escrow.scheduleId = scheduleId;
    await escrow.save();
  }

  const schedule = await RecurringSchedule.get(scheduleId.toString());
  if (!schedule) return;
  // periods_funded increases by exactly one per `fund_next`, so it orders
  // these events even within one ledger: a replayed or out-of-order older
  // `funded` never rewinds the count or the next due time.
  if (periodsFunded <= schedule.periodsFunded) return;
  schedule.periodsFunded = periodsFunded;
  schedule.nextDue = nextDue;
  if (ledger > schedule.updatedLedger) schedule.updatedLedger = ledger;
  await schedule.save();
}

/** `cancel`: `(payer, periods_funded)`. Cancellation is final on-chain. */
async function applyScheduleCancel(scheduleId: bigint, values: unknown[], ledger: bigint): Promise<void> {
  if (values.length !== 2 || values[0] == null || toBigInt(values[1]) === undefined) return;

  const schedule = await RecurringSchedule.get(scheduleId.toString());
  if (!schedule) return;
  // periods_funded is the count the contract already reported through
  // `funded`, so only the flag changes. Period escrows already created are
  // independent records and are not touched.
  schedule.cancelled = true;
  if (ledger > schedule.updatedLedger) schedule.updatedLedger = ledger;
  await schedule.save();
}

async function recordEvent(event: SorobanEvent, escrowId: bigint, action: string, ledger: bigint): Promise<void> {
  const timestamp = eventTimestamp(event);
  if (timestamp === null) return;
  await new EscrowEvent(`${event.txHash}-${event.id}`, escrowId, action, event.txHash, ledger, timestamp).save();
}

/** The event's ledger close time from SubQuery's `ledgerClosedAt`, or null when absent/invalid. */
function eventTimestamp(event: SorobanEvent): Date | null {
  if (typeof event.ledgerClosedAt !== "string" || event.ledgerClosedAt.length === 0) return null;
  const timestamp = new Date(event.ledgerClosedAt);
  return Number.isNaN(timestamp.getTime()) ? null : timestamp;
}

/** The event's ledger sequence, or null when SubQuery did not resolve it. */
function eventLedger(event: SorobanEvent): bigint | null {
  const sequence = event.ledger?.sequence;
  return typeof sequence === "number" ? BigInt(sequence) : null;
}

/** Converts a decoded Soroban integer to bigint, or undefined when it is not one. */
function toBigInt(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  return undefined;
}
