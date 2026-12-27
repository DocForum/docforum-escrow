// Not `@stellar/stellar-sdk`: its HTTP client needs browser globals such as
// `Event` that SubQuery's sandbox lacks, so every event would fail. This is the
// library SubQuery itself decodes events with.
import { scValToNative } from "@stellar/stellar-base";
import type { SorobanEvent } from "@subql/types-stellar";
import { Contribution, Escrow, EscrowEvent, RecurringSchedule, SchedulePeriod } from "../entities";
import {
  ESCROW_TOPIC_NAMESPACE,
  PARTIAL_TOPICS,
  SCHEDULE_TOPIC_NAMESPACE,
  type PartialAction,
} from "../topics";

/** Lifecycle snapshots: topics are `("ESCROW", action, escrow_id)`. */
const SNAPSHOT_ACTIONS = new Set(["created", "released", "refunded", "cancelled"]);

const PARTIAL_ACTIONS = new Set<string>(PARTIAL_TOPICS);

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

/** Schema version a versioned `ESCROW` snapshot leads with (ADR 0017). */
const SNAPSHOT_SCHEMA_V2 = 2;

/** One lifecycle snapshot, decoded from any supported layout. */
export interface DecodedSnapshot {
  schemaVersion: 1 | 2;
  payer: unknown;
  payee: unknown;
  token: unknown;
  rawAmount: unknown;
  conditionRef: unknown;
  rawReleasers: unknown;
  rawThreshold: unknown;
  rawRefundAfter: unknown;
  notifyPayee: unknown;
  requiresAcceptance: unknown;
  rawAcceptedAt: unknown;
  status: unknown;
  feeRecipient: unknown;
  rawFeeBps: unknown;
  /** Schema 2 only; `undefined` for schema-1 events, which never carried them. */
  refundTo?: unknown;
  rawReleaseNotBefore?: unknown;
  rawPayees?: unknown;
  rawAttester?: unknown;
  rawSpender?: unknown;
}

/**
 * Decodes an `ESCROW` payload in either layout, or returns `undefined` for a
 * shape it does not recognise (never mis-reads one as the other):
 *
 * - schema 1: the unversioned flat tuple of 12 values, or 13 with the nested
 *   `(fee_recipient, fee_bps)` pair (docs/adr/0010). Slot 0 is the payer.
 * - schema 2 (issue #291, docs/adr/0017): `(2, (payer, payee, token, amount,
 *   condition_ref, status), (releasers, threshold), (refund_after,
 *   refund_to), (release_not_before, requires_acceptance, accepted_at,
 *   notify_payee), payees, (fee_recipient, fee_bps), attester, spender)`. Trailing
 *   values a later contract appends, at the top level or inside a group, are
 *   ignored. A different leading version is rejected, not guessed at.
 */
export function decodeSnapshot(raw: unknown): DecodedSnapshot | undefined {
  if (!Array.isArray(raw)) return undefined;
  const lead = raw[0];
  if (typeof lead === "number" || typeof lead === "bigint") {
    if (Number(lead) !== SNAPSHOT_SCHEMA_V2 || raw.length < 8) return undefined;
    const [, parties, auth, refund, release, rawPayees, fee, rawAttester, rawSpender] = raw;
    if (!isGroup(parties, 6) || !isGroup(auth, 2) || !isGroup(refund, 2) || !isGroup(release, 4) || !isGroup(fee, 2)) return undefined;
    const [payer, payee, token, rawAmount, conditionRef, status] = parties;
    const [rawReleasers, rawThreshold] = auth;
    const [rawRefundAfter, refundTo] = refund;
    const [rawReleaseNotBefore, requiresAcceptance, rawAcceptedAt, notifyPayee] = release;
    const [feeRecipient, rawFeeBps] = fee;
    return { schemaVersion: 2, payer, payee, token, rawAmount, conditionRef, rawReleasers, rawThreshold, rawRefundAfter, notifyPayee, requiresAcceptance, rawAcceptedAt, status, feeRecipient, rawFeeBps, refundTo, rawReleaseNotBefore, rawPayees, rawAttester, rawSpender };
  }
  // 13 fields since the optional protocol fee was appended as one nested
  // (recipient, bps) pair (docs/adr/0010); older 12-field events are still
  // indexed fee-free.
  if (raw.length !== 12 && raw.length !== 13) return undefined;
  const [payer, payee, token, rawAmount, conditionRef, rawReleasers, rawThreshold, rawRefundAfter, notifyPayee, requiresAcceptance, rawAcceptedAt, status, rawFee] = raw;
  const [feeRecipient, rawFeeBps] = Array.isArray(rawFee) ? rawFee : [null, null];
  return { schemaVersion: 1, payer, payee, token, rawAmount, conditionRef, rawReleasers, rawThreshold, rawRefundAfter, notifyPayee, requiresAcceptance, rawAcceptedAt, status, feeRecipient, rawFeeBps };
}

function isGroup(value: unknown, minLength: number): value is unknown[] {
  return Array.isArray(value) && value.length >= minLength;
}

/**
 * Schema-2 payout shares as parallel arrays. An empty list is the ordinary
 * single full share to `payee`, which the contract leaves implied.
 */
function decodePayees(raw: unknown, payee: string): { payees: string[]; basisPoints: number[] } | undefined {
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return { payees: [payee], basisPoints: [10_000] };
  const payees: string[] = [];
  const basisPoints: number[] = [];
  for (const share of raw) {
    if (!Array.isArray(share) || share.length < 2 || share[0] == null) return undefined;
    const bps = toBigInt(share[1]);
    if (bps === undefined) return undefined;
    payees.push(String(share[0]));
    basisPoints.push(Number(bps));
  }
  return { payees, basisPoints };
}

function attesterHex(raw: unknown): string | undefined {
  if (raw == null) return undefined;
  // Not `instanceof Uint8Array`: bytes that cross SubQuery's sandbox boundary can
  // belong to another realm, where that check is false.
  if (typeof raw !== "object" || typeof (raw as Uint8Array).length !== "number") return undefined;
  return Array.from(raw as Uint8Array, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Applies an `ESCROW` snapshot in any supported layout (see {@link decodeSnapshot}). */
async function applySnapshot(event: SorobanEvent, action: string, rawId: unknown): Promise<void> {
  const escrowId = toBigInt(rawId);
  if (escrowId === undefined) return;

  const decoded = decodeSnapshot(scValToNative(event.value));
  if (!decoded) return;
  const { payer, payee, token, rawAmount, conditionRef, rawReleasers, rawThreshold, rawRefundAfter, notifyPayee, requiresAcceptance, rawAcceptedAt, status, feeRecipient, rawFeeBps } = decoded;
  if (typeof conditionRef !== "string" || typeof status !== "string" || typeof notifyPayee !== "boolean" || typeof requiresAcceptance !== "boolean" || !Array.isArray(rawReleasers)) return;
  const shares = decoded.schemaVersion === 2 ? decodePayees(decoded.rawPayees, String(payee)) : undefined;
  if (decoded.schemaVersion === 2 && (!shares || decoded.refundTo == null)) return;

  const ledger = eventLedger(event);
  if (ledger === null) return;
  const amount = toBigInt(rawAmount) ?? 0n;
  const releasers = rawReleasers.map(String);
  const threshold = toBigInt(rawThreshold) ?? 0n;

  const existing = await Escrow.get(escrowId.toString());
  const record =
    existing ??
    // The generated entity constructor takes every non-nullable field, so seed
    // it with this snapshot and then apply the nullable ones below.
    new Escrow(escrowId.toString(), escrowId, String(payer), String(payee), String(token), amount, conditionRef, releasers, threshold, notifyPayee, requiresAcceptance, status, ledger);
  if (!existing) {
    // A schedule's `funded` event may have been processed before this period
    // escrow's first snapshot; it left the link behind in SchedulePeriod. A
    // stored record keeps whatever scheduleId it already has: snapshots never
    // carry one, so they never clear it.
    const period = await SchedulePeriod.get(escrowId.toString());
    if (period) record.scheduleId = period.scheduleId;
  }
  record.escrowId = escrowId;
  record.payer = String(payer);
  record.payee = String(payee);
  record.token = String(token);
  record.amount = amount;
  record.conditionRef = conditionRef;
  record.releasers = releasers;
  record.threshold = threshold;
  record.refundAfter = rawRefundAfter == null ? undefined : toBigInt(rawRefundAfter);
  record.notifyPayee = notifyPayee;
  record.requiresAcceptance = requiresAcceptance;
  record.acceptedAt = rawAcceptedAt == null ? undefined : toBigInt(rawAcceptedAt);
  record.feeRecipient = feeRecipient == null ? undefined : String(feeRecipient);
  record.feeBps = rawFeeBps == null ? undefined : toBigInt(rawFeeBps);
  if (decoded.schemaVersion === 2) {
    record.refundTo = String(decoded.refundTo);
    record.releaseNotBefore = decoded.rawReleaseNotBefore == null ? undefined : toBigInt(decoded.rawReleaseNotBefore);
    record.payees = shares?.payees;
    record.payeeBasisPoints = shares?.basisPoints;
    record.attester = attesterHex(decoded.rawAttester);
    record.spender = decoded.rawSpender == null ? undefined : String(decoded.rawSpender);
  }
  record.status = status;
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

  // The paid split rides along in the history row for `settled`, so a split is
  // visible without re-deriving it from the stored record.
  const raw = scValToNative(event.value);
  const values = Array.isArray(raw) ? raw : [];
  // The `#[contractevent]` payload of `RefundDeadlineExtended` decodes to a
  // map (its two non-topic fields), unlike the tuple payloads of the
  // hand-published narrow events.
  const map = raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};

  // Ordering guard: SubQuery delivers events in chain order, but a replayed or
  // out-of-order older event must never overwrite fields a newer snapshot (or
  // newer partial event) already set.
  if (ledger >= record.updatedLedger) {
    const applied = applyPartialFields(action, values, map, record);
    if (!applied) return;
    record.updatedLedger = ledger;
    await record.save();
    // Pooled escrows also keep one record per contributor (issue #595), under
    // the same ordering guard as the escrow it belongs to.
    if (action === "contrib" || action === "claimed") {
      await applyContribution(event, action, escrowId, values, ledger);
    }
  }

  const split = action === "settled"
    ? { payeeAmount: toBigInt(values[0]), payerAmount: toBigInt(values[1]) }
    : undefined;
  await recordEvent(event, escrowId, action, ledger, split);
}

/** Applies one event's fields; returns false when the payload is malformed. */
function applyPartialFields(
  action: PartialAction,
  values: unknown[],
  map: Record<string, unknown>,
  record: Escrow,
): boolean {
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
    case "settled": {
      if (values.length < 2) return false;
      const payeeAmount = toBigInt(values[0]);
      const payerAmount = toBigInt(values[1]);
      if (payeeAmount === undefined || payerAmount === undefined) return false;
      // `settle` releases the escrow and reclaims its record (docs/adr/0013),
      // publishing only `(settled, escrow_id)` with the paid split — no ESCROW
      // snapshot. Mark the indexed record Released and keep the split visible
      // both on the record and in the event history.
      record.status = "Released";
      record.payeeAmount = payeeAmount;
      record.payerAmount = payerAmount;
      return true;
    }
    case "refund_deadline_extended": {
      const newDeadline = toBigInt(map.new_deadline);
      if (newDeadline === undefined) return false;
      // `extend_refund_after` only ever moves the deadline later, so applying
      // the event's new_deadline keeps `refundAfter` truthful for
      // "refund opens in…" reads served from the index.
      record.refundAfter = newDeadline;
      return true;
    }
  }
}

/**
 * Folds one `contrib` or `claimed` event into the contributor's record. The
 * escrow's `amount` is only a running total, so who funded a pooled escrow and
 * who has already claimed from a failed round would otherwise be lost.
 *
 * `contrib (payer, amount, funded)` carries the delta this payer added, not the
 * pool total, so the record accumulates it. `claimed (contributor,
 * refund_amount)` marks that contributor's record refunded.
 */
async function applyContribution(
  event: SorobanEvent,
  action: "contrib" | "claimed",
  escrowId: bigint,
  values: unknown[],
  ledger: bigint,
): Promise<void> {
  if (values.length < 2) return;
  const [rawContributor] = values;
  if (rawContributor == null) return;

  const contributor = String(rawContributor);
  const delta = action === "contrib" ? toBigInt(values[1]) : undefined;
  if (action === "contrib" && delta === undefined) return;

  const id = contributionId(escrowId, contributor);
  const record =
    (await Contribution.get(id)) ?? new Contribution(id, escrowId, contributor, 0n, false, ledger);

  // Replay protection: a replayed block must not add the same delta twice.
  const eventId = `${event.txHash}-${event.id}`;
  if (record.lastEventId === eventId) return;
  // Same ledger-ordering guard as the escrow record: an older event must never
  // move a record a newer event already applied.
  if (ledger < record.updatedLedger) return;

  record.escrowId = escrowId;
  record.contributor = contributor;
  if (delta === undefined) {
    record.refunded = true;
  } else {
    record.amount = (record.amount ?? 0n) + delta;
  }
  record.updatedLedger = ledger;
  record.lastEventId = eventId;
  await record.save();
}

/** A contribution is keyed by the escrow and the contributing address. */
function contributionId(escrowId: bigint, contributor: string): string {
  return `${escrowId.toString()}-${contributor}`;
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

async function recordEvent(
  event: SorobanEvent,
  escrowId: bigint,
  action: string,
  ledger: bigint,
  split?: { payeeAmount?: bigint; payerAmount?: bigint },
): Promise<void> {
  const timestamp = eventTimestamp(event);
  if (timestamp === null) return;
  const record = new EscrowEvent(`${event.txHash}-${event.id}`, escrowId, action, event.txHash, ledger, timestamp);
  if (split?.payeeAmount !== undefined) record.payeeAmount = split.payeeAmount;
  if (split?.payerAmount !== undefined) record.payerAmount = split.payerAmount;
  await record.save();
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
