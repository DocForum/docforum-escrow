import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import type { SorobanEvent } from "@subql/types-stellar";

// In-memory fakes for the generated SubQuery entities. The mapping imports them
// through src/entities, which is mocked here, so these tests need no codegen,
// database or network.
const store = vi.hoisted(() => ({
  escrows: new Map<string, Record<string, unknown>>(),
  events: [] as Record<string, unknown>[],
  schedules: new Map<string, Record<string, unknown>>(),
  periods: new Map<string, Record<string, unknown>>(),
}));

vi.mock("../src/entities", () => {
  class Escrow {
    id: string;
    constructor(id: string, ...fields: unknown[]) {
      this.id = id;
      void fields;
    }
    static async get(id: string): Promise<Escrow | undefined> {
      const saved = store.escrows.get(id);
      if (!saved) return undefined;
      return Object.assign(new Escrow(id), saved);
    }
    async save(): Promise<void> {
      store.escrows.set(this.id, { ...this });
    }
  }
  class EscrowEvent {
    id: string;
    escrowId: bigint;
    action: string;
    transactionHash: string;
    ledger: bigint;
    timestamp: Date;
    constructor(id: string, escrowId: bigint, action: string, transactionHash: string, ledger: bigint, timestamp: Date) {
      this.id = id;
      this.escrowId = escrowId;
      this.action = action;
      this.transactionHash = transactionHash;
      this.ledger = ledger;
      this.timestamp = timestamp;
    }
    async save(): Promise<void> {
      store.events.push({ ...this });
    }
  }
  class RecurringSchedule {
    id: string;
    constructor(
      id: string,
      public scheduleId?: bigint,
      public payer?: string,
      public payee?: string,
      public token?: string,
      public amount?: bigint,
      public periodSeconds?: bigint,
      public totalPeriods?: bigint,
      public periodsFunded?: bigint,
      public nextDue?: bigint,
      public cancelled?: boolean,
      public updatedLedger?: bigint,
    ) {
      this.id = id;
    }
    static async get(id: string): Promise<RecurringSchedule | undefined> {
      const saved = store.schedules.get(id);
      if (!saved) return undefined;
      return Object.assign(new RecurringSchedule(id), saved);
    }
    async save(): Promise<void> {
      store.schedules.set(this.id, { ...this });
    }
  }
  class SchedulePeriod {
    id: string;
    constructor(
      id: string,
      public escrowId?: bigint,
      public scheduleId?: bigint,
      public period?: bigint,
      public ledger?: bigint,
    ) {
      this.id = id;
    }
    static async get(id: string): Promise<SchedulePeriod | undefined> {
      const saved = store.periods.get(id);
      if (!saved) return undefined;
      return Object.assign(new SchedulePeriod(id), saved);
    }
    async save(): Promise<void> {
      store.periods.set(this.id, { ...this });
    }
  }
  return { Escrow, EscrowEvent, RecurringSchedule, SchedulePeriod };
});

const { handleEscrowEvent } = await import("../src/mappings/index.js");

const account = () => Keypair.random().publicKey();
const contractAddress = () => StrKey.encodeContract(randomBytes(32));

const CONTRACT_ID = contractAddress();
const PAYER = account();
const PAYEE = account();
const OTHER_PAYEE = account();
const RELEASER = account();
const NEW_RELEASER = account();
const TOKEN = contractAddress();

const address = (value: string) => nativeToScVal(value, { type: "address" });
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u64 = (value: bigint) => nativeToScVal(value, { type: "u64" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });
const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
const text = (value: string) => nativeToScVal(value, { type: "string" });
const bool = (value: boolean) => xdr.ScVal.scvBool(value);
const vec = (values: xdr.ScVal[]) => xdr.ScVal.scvVec(values);
const none = () => xdr.ScVal.scvVoid();

interface SnapshotFields {
  payer?: string;
  payee?: string;
  amount?: bigint;
  releasers?: string[];
  threshold?: number;
  refundAfter?: bigint | null;
  acceptedAt?: bigint | null;
  status?: string;
  payees?: string[];
  refundTo?: string;
  releaseNotBefore?: bigint | null;
}

/** Builds the `ESCROW` snapshot payload: 12 fields, or 13 with the nested fee. */
function snapshotValue(fields: SnapshotFields = {}, options: { withFee?: boolean } = {}): xdr.ScVal {
  const parts: xdr.ScVal[] = [
    address(fields.payer ?? PAYER),
    address(fields.payee ?? PAYEE),
    address(TOKEN),
    i128(fields.amount ?? 1_000n),
    text("invoice-1"),
    vec((fields.releasers ?? [RELEASER]).map(address)),
    u32(fields.threshold ?? 1),
    fields.refundAfter == null ? none() : u64(fields.refundAfter),
    bool(true),
    bool(false),
    fields.acceptedAt == null ? none() : u64(fields.acceptedAt),
    symbol(fields.status ?? "Funded"),
  ];
  if (options.withFee) {
    parts.push(vec([address(OTHER_PAYEE), u32(25)]));
  }
  return vec(parts);
}

const mapEntry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: symbol(key), val });

/**
 * Builds the current `EscrowStateEvent` payload (issue #291): a map keyed by
 * field name, carrying every `EscrowData` field plus a leading schema version.
 */
function snapshotMapValue(fields: SnapshotFields = {}, options: { withFee?: boolean } = {}): xdr.ScVal {
  return xdr.ScVal.scvMap([
    mapEntry("schema_version", u32(1)),
    mapEntry("payer", address(fields.payer ?? PAYER)),
    mapEntry("payee", address(fields.payee ?? PAYEE)),
    mapEntry("token", address(TOKEN)),
    mapEntry("amount", i128(fields.amount ?? 1_000n)),
    mapEntry("condition_ref", text("invoice-1")),
    mapEntry("status", symbol(fields.status ?? "Funded")),
    mapEntry("releasers", vec((fields.releasers ?? [RELEASER]).map(address))),
    mapEntry("threshold", u32(fields.threshold ?? 1)),
    mapEntry("refund_after", fields.refundAfter == null ? none() : u64(fields.refundAfter)),
    mapEntry("payees", vec((fields.payees ?? []).map(address))),
    mapEntry("notify_payee", bool(true)),
    mapEntry("requires_acceptance", bool(false)),
    mapEntry("accepted_at", fields.acceptedAt == null ? none() : u64(fields.acceptedAt)),
    mapEntry("refund_to", address(fields.refundTo ?? PAYEE)),
    mapEntry("release_not_before", fields.releaseNotBefore == null ? none() : u64(fields.releaseNotBefore)),
    mapEntry("fee_recipient", options.withFee ? address(OTHER_PAYEE) : none()),
    mapEntry("fee_bps", options.withFee ? u32(25) : none()),
    mapEntry("attester", none()),
  ]);
}

const CLOSE_TIME = "2026-01-01T00:00:00Z";

function event(topic: unknown[], value: xdr.ScVal, ledger = 100, ledgerClosedAt = CLOSE_TIME): SorobanEvent {
  return {
    type: "contract",
    contractId: CONTRACT_ID,
    topic: topic.map((item) =>
      typeof item === "string" ? symbol(item) : nativeToScVal(item as bigint, { type: "u64" }),
    ),
    value,
    txHash: `tx-${ledger}`,
    id: `${ledger}-0`,
    ledgerClosedAt,
    // SubQuery resolves the event's ledger to a full block record.
    ledger: { sequence: ledger },
  } as unknown as SorobanEvent;
}

const snapshot = (id: bigint, fields: SnapshotFields = {}, ledger = 100, withFee = false) =>
  event(["ESCROW", "created", id], snapshotValue(fields, { withFee }), ledger);

/** An `ESCROW` snapshot in the current map shape (issue #291). */
const snapshotMap = (id: bigint, fields: SnapshotFields = {}, ledger = 100, withFee = false) =>
  event(["ESCROW", "created", id], snapshotMapValue(fields, { withFee }), ledger);

const partial = (action: string, id: bigint, values: xdr.ScVal[], ledger = 100) =>
  event([action, id], vec(values), ledger);

function seedEscrow(id: bigint, overrides: Record<string, unknown> = {}): void {
  store.escrows.set(id.toString(), {
    id: id.toString(),
    escrowId: id,
    payer: PAYER,
    payee: PAYEE,
    token: TOKEN,
    amount: 1_000n,
    conditionRef: "invoice-1",
    releasers: [RELEASER],
    threshold: 1n,
    refundAfter: undefined,
    notifyPayee: true,
    requiresAcceptance: false,
    acceptedAt: undefined,
    feeRecipient: undefined,
    feeBps: undefined,
    status: "Funded",
    updatedLedger: 100n,
    ...overrides,
  });
}

/** `("schedule", action, schedule_id)` with the payload `recurring.rs` publishes. */
const scheduleEvent = (action: string, id: bigint, values: xdr.ScVal[], ledger = 100) =>
  event(["schedule", action, id], vec(values), ledger);

const scheduleCreated = (id: bigint, ledger = 100) =>
  scheduleEvent(
    "created",
    id,
    [address(PAYER), address(PAYEE), address(TOKEN), i128(250n), u64(2_592_000n), u32(12), u64(1_800_000_000n)],
    ledger,
  );

const scheduleFunded = (id: bigint, escrowId: bigint, periodsFunded: number, nextDue: bigint, ledger = 100) =>
  scheduleEvent("funded", id, [u64(escrowId), u32(periodsFunded), u64(nextDue)], ledger);

const scheduleCancel = (id: bigint, periodsFunded: number, ledger = 100) =>
  scheduleEvent("cancel", id, [address(PAYER), u32(periodsFunded)], ledger);

beforeEach(() => {
  store.escrows.clear();
  store.events.length = 0;
  store.schedules.clear();
  store.periods.clear();
});

describe("ESCROW snapshots", () => {
  it("indexes the 13-field layout including the nested protocol fee", async () => {
    await handleEscrowEvent(snapshot(1n, {}, 100, true));

    const record = store.escrows.get("1");
    expect(record).toMatchObject({
      payer: PAYER,
      payee: PAYEE,
      amount: 1_000n,
      conditionRef: "invoice-1",
      releasers: [RELEASER],
      threshold: 1n,
      status: "Funded",
      updatedLedger: 100n,
      feeRecipient: OTHER_PAYEE,
      feeBps: 25n,
    });
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({
      escrowId: 1n,
      action: "created",
      ledger: 100n,
      timestamp: new Date(CLOSE_TIME),
    });
  });

  it("records the event timestamp from the ledger close time", async () => {
    await handleEscrowEvent(event(["ESCROW", "released", 4n], snapshotValue({ status: "Released" }), 120, "2026-02-03T04:05:06Z"));

    expect(store.events.at(-1)).toMatchObject({
      escrowId: 4n,
      action: "released",
      ledger: 120n,
      timestamp: new Date("2026-02-03T04:05:06Z"),
    });
  });

  it("skips history recording when the ledger close time is missing or invalid", async () => {
    await handleEscrowEvent(event(["ESCROW", "created", 5n], snapshotValue(), 100, ""));
    await handleEscrowEvent(event(["ESCROW", "created", 6n], snapshotValue(), 100, "not-a-date"));

    expect(store.events).toHaveLength(0);
  });

  it("indexes the older 12-field layout as fee-free", async () => {
    await handleEscrowEvent(snapshot(2n, { status: "Released", amount: 4_200n }));

    const record = store.escrows.get("2");
    expect(record).toMatchObject({ amount: 4_200n, status: "Released" });
    expect(record?.feeRecipient).toBeUndefined();
    expect(record?.feeBps).toBeUndefined();
  });

  it("indexes the current map layout, including refund_to, release_not_before and payees", async () => {
    await handleEscrowEvent(
      snapshotMap(20n, {
        amount: 5_000n,
        status: "Funded",
        payees: [PAYEE, OTHER_PAYEE],
        refundTo: PAYER,
        releaseNotBefore: 1_900_000_000n,
        refundAfter: 1_800_000_000n,
      }),
    );

    // The map carries every EscrowData field, but here only the escrow's own
    // record matters: it should store the post-#291 fields, fee-free when the
    // payload's fee options are None.
    expect(store.escrows.get("20")).toMatchObject({
      payer: PAYER,
      payee: PAYEE,
      token: TOKEN,
      amount: 5_000n,
      conditionRef: "invoice-1",
      releasers: [RELEASER],
      threshold: 1n,
      refundAfter: 1_800_000_000n,
      refundTo: PAYER,
      releaseNotBefore: 1_900_000_000n,
      payees: [PAYEE, OTHER_PAYEE],
      status: "Funded",
      updatedLedger: 100n,
    });
    expect(store.escrows.get("20")?.feeRecipient).toBeUndefined();
    expect(store.escrows.get("20")?.feeBps).toBeUndefined();
    expect(store.events.at(-1)).toMatchObject({ escrowId: 20n, action: "created" });
  });

  it("indexes the map layout's nested protocol fee", async () => {
    await handleEscrowEvent(snapshotMap(21n, {}, 100, true));

    expect(store.escrows.get("21")).toMatchObject({ feeRecipient: OTHER_PAYEE, feeBps: 25n });
  });

  it("leaves payees unset for a non-split map escrow", async () => {
    await handleEscrowEvent(snapshotMap(22n));

    expect(store.escrows.get("22")?.payees).toBeUndefined();
    // The default refund destination is still carried and stored.
    expect(store.escrows.get("22")).toMatchObject({ refundTo: PAYEE });
  });

  it("never clears a stored payee list or refund destination on a legacy array", async () => {
    seedEscrow(23n, { payees: [PAYEE, OTHER_PAYEE], refundTo: PAYER });

    await handleEscrowEvent(event(["ESCROW", "released", 23n], snapshotValue({ status: "Released" }), 300));

    // The legacy array carries neither field, so the snapshot must not wipe the
    // values it cannot speak to. Only the fields it does carry are updated.
    const record = store.escrows.get("23");
    expect(record).toMatchObject({ status: "Released", updatedLedger: 300n });
    expect(record?.payees).toEqual([PAYEE, OTHER_PAYEE]);
    expect(record?.refundTo).toBe(PAYER);
  });

  it("ignores unknown lifecycle actions and malformed payloads", async () => {
    await handleEscrowEvent(event(["ESCROW", "unknown-action", 3n], snapshotValue()));
    await handleEscrowEvent(event(["ESCROW", "created", 3n], vec([symbol("short")])));
    expect(store.escrows.size).toBe(0);
    expect(store.events).toHaveLength(0);
  });
});

describe("non-lifecycle events", () => {
  it("applies pay_xfer to the payee only", async () => {
    seedEscrow(10n);

    await handleEscrowEvent(partial("pay_xfer", 10n, [address(PAYEE), address(OTHER_PAYEE)], 101));

    expect(store.escrows.get("10")).toMatchObject({
      payee: OTHER_PAYEE,
      amount: 1_000n,
      releasers: [RELEASER],
      updatedLedger: 101n,
    });
    expect(store.events.at(-1)).toMatchObject({
      action: "pay_xfer",
      escrowId: 10n,
      timestamp: new Date(CLOSE_TIME),
    });
  });

  it("applies rotate to the releaser set", async () => {
    seedEscrow(11n, { releasers: [RELEASER, OTHER_PAYEE], threshold: 2n });

    await handleEscrowEvent(partial("rotate", 11n, [address(RELEASER), address(NEW_RELEASER)]));

    expect(store.escrows.get("11")).toMatchObject({
      releasers: [NEW_RELEASER, OTHER_PAYEE],
      threshold: 2n,
    });
  });

  it("applies top_up's updated total", async () => {
    seedEscrow(12n);

    await handleEscrowEvent(partial("top_up", 12n, [i128(500n), i128(1_500n)]));

    expect(store.escrows.get("12")).toMatchObject({ amount: 1_500n });
  });

  it("applies accepted's timestamp", async () => {
    seedEscrow(13n, { requiresAcceptance: true });

    await handleEscrowEvent(partial("accepted", 13n, [address(PAYEE), u64(1_700_000_000n)]));

    expect(store.escrows.get("13")).toMatchObject({ acceptedAt: 1_700_000_000n });
  });

  it("applies contribute's new funded total", async () => {
    seedEscrow(14n, { amount: 0n });

    await handleEscrowEvent(partial("contrib", 14n, [address(PAYER), i128(300n), i128(300n)], 102));
    await handleEscrowEvent(partial("contrib", 14n, [address(OTHER_PAYEE), i128(200n), i128(500n)], 103));

    expect(store.escrows.get("14")).toMatchObject({ amount: 500n, updatedLedger: 103n });
  });

  it("applies claimed's refund to the remaining amount", async () => {
    seedEscrow(15n, { amount: 500n });

    await handleEscrowEvent(partial("claimed", 15n, [address(PAYER), i128(200n)]));

    expect(store.escrows.get("15")).toMatchObject({ amount: 300n });
  });

  it("never lets an older event overwrite a newer snapshot", async () => {
    seedEscrow(16n, { payee: OTHER_PAYEE, updatedLedger: 200n });

    await handleEscrowEvent(partial("pay_xfer", 16n, [address(PAYEE), address(PAYEE)], 150));

    expect(store.escrows.get("16")).toMatchObject({ payee: OTHER_PAYEE, updatedLedger: 200n });
    // The event still happened, so it stays in the escrow's history.
    expect(store.events.at(-1)).toMatchObject({ action: "pay_xfer", ledger: 150n });
  });

  it("skips events for escrows created before the start ledger", async () => {
    await expect(
      handleEscrowEvent(partial("pay_xfer", 99n, [address(PAYEE), address(OTHER_PAYEE)])),
    ).resolves.toBeUndefined();
    expect(store.escrows.size).toBe(0);
    expect(store.events).toHaveLength(0);
  });

  it("ignores malformed payloads without touching the record", async () => {
    seedEscrow(17n);

    await handleEscrowEvent(partial("top_up", 17n, [i128(500n)]));
    await handleEscrowEvent(partial("contrib", 17n, [address(PAYER), i128(500n)]));

    expect(store.escrows.get("17")).toMatchObject({ amount: 1_000n, updatedLedger: 100n });
  });
});

describe("recurring schedules", () => {
  it("stores a created schedule with nothing funded yet", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));

    expect(store.schedules.get("7")).toEqual({
      id: "7",
      scheduleId: 7n,
      payer: PAYER,
      payee: PAYEE,
      token: TOKEN,
      amount: 250n,
      periodSeconds: 2_592_000n,
      totalPeriods: 12n,
      periodsFunded: 0n,
      nextDue: 1_800_000_000n,
      cancelled: false,
      updatedLedger: 200n,
    });
    // The created payload has no condition_ref, so none is stored.
    expect(store.schedules.get("7")).not.toHaveProperty("conditionRef");
    // Schedule events are not escrow transitions.
    expect(store.events).toHaveLength(0);
  });

  it("links the period escrow when its snapshot comes first in the ledger", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    // fund_next publishes the period escrow's snapshot, then `funded`, in one transaction.
    await handleEscrowEvent(snapshot(40n, { amount: 250n }, 300));
    await handleEscrowEvent(scheduleFunded(7n, 40n, 1, 1_802_592_000n, 300));

    expect(store.escrows.get("40")).toMatchObject({ scheduleId: 7n, amount: 250n, updatedLedger: 300n });
    expect(store.schedules.get("7")).toMatchObject({
      periodsFunded: 1n,
      nextDue: 1_802_592_000n,
      updatedLedger: 300n,
    });
    expect(store.periods.get("40")).toMatchObject({ escrowId: 40n, scheduleId: 7n, period: 1n, ledger: 300n });
  });

  it("links the period escrow when the funded event comes first in the ledger", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    await handleEscrowEvent(scheduleFunded(7n, 41n, 1, 1_802_592_000n, 300));
    await handleEscrowEvent(snapshot(41n, { amount: 250n }, 300));
    // An escrow that is not a schedule period stays unlinked.
    await handleEscrowEvent(snapshot(42n, {}, 300));

    expect(store.escrows.get("41")).toMatchObject({ scheduleId: 7n, amount: 250n, updatedLedger: 300n });
    expect(store.escrows.get("42")?.scheduleId).toBeUndefined();
    expect(store.schedules.get("7")).toMatchObject({ periodsFunded: 1n, nextDue: 1_802_592_000n });
  });

  it("keeps the link through the period escrow's later snapshots", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    await handleEscrowEvent(snapshot(43n, {}, 300));
    await handleEscrowEvent(scheduleFunded(7n, 43n, 1, 1_802_592_000n, 300));
    await handleEscrowEvent(event(["ESCROW", "released", 43n], snapshotValue({ status: "Released" }), 310));

    expect(store.escrows.get("43")).toMatchObject({ scheduleId: 7n, status: "Released", updatedLedger: 310n });
  });

  it("never lets an older funded event rewind the schedule", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    await handleEscrowEvent(scheduleFunded(7n, 51n, 2, 1_805_184_000n, 400));
    // Period 1, delivered late (a replay or out-of-order delivery).
    await handleEscrowEvent(scheduleFunded(7n, 50n, 1, 1_802_592_000n, 300));

    expect(store.schedules.get("7")).toMatchObject({
      periodsFunded: 2n,
      nextDue: 1_805_184_000n,
      updatedLedger: 400n,
    });
    // Both period escrows are still linked to the schedule.
    expect(store.periods.get("50")).toMatchObject({ scheduleId: 7n, period: 1n });
    expect(store.periods.get("51")).toMatchObject({ scheduleId: 7n, period: 2n });
  });

  it("orders two funded events in one ledger by periods_funded", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    // A late keeper can fund two due periods in the same ledger.
    await handleEscrowEvent(scheduleFunded(7n, 53n, 2, 1_805_184_000n, 400));
    await handleEscrowEvent(scheduleFunded(7n, 52n, 1, 1_802_592_000n, 400));

    expect(store.schedules.get("7")).toMatchObject({ periodsFunded: 2n, nextDue: 1_805_184_000n });
  });

  it("marks a cancelled schedule and leaves its period escrows alone", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    await handleEscrowEvent(snapshot(60n, {}, 300));
    await handleEscrowEvent(scheduleFunded(7n, 60n, 1, 1_802_592_000n, 300));
    await handleEscrowEvent(scheduleCancel(7n, 1, 500));

    expect(store.schedules.get("7")).toMatchObject({
      cancelled: true,
      periodsFunded: 1n,
      nextDue: 1_802_592_000n,
      updatedLedger: 500n,
    });
    expect(store.escrows.get("60")).toMatchObject({ scheduleId: 7n, status: "Funded", updatedLedger: 300n });
  });

  it("does not rewind a schedule when its created event is replayed", async () => {
    await handleEscrowEvent(scheduleCreated(7n, 200));
    await handleEscrowEvent(scheduleFunded(7n, 70n, 1, 1_802_592_000n, 300));
    await handleEscrowEvent(scheduleCancel(7n, 1, 400));
    await handleEscrowEvent(scheduleCreated(7n, 200));

    expect(store.schedules.get("7")).toMatchObject({ periodsFunded: 1n, cancelled: true, updatedLedger: 400n });
  });

  it("links period escrows of a schedule created before the start ledger", async () => {
    await handleEscrowEvent(scheduleFunded(8n, 80n, 3, 1_807_776_000n, 300));
    await handleEscrowEvent(snapshot(80n, {}, 300));
    await handleEscrowEvent(scheduleCancel(8n, 3, 400));

    // No schedule record to update, but the period escrow is new and indexed.
    expect(store.schedules.size).toBe(0);
    expect(store.escrows.get("80")).toMatchObject({ scheduleId: 8n });
  });

  it("ignores malformed schedule payloads", async () => {
    await handleEscrowEvent(
      scheduleEvent("created", 9n, [address(PAYER), address(PAYEE), address(TOKEN), i128(250n), u64(60n), u32(3)]),
    );
    expect(store.schedules.size).toBe(0);

    await handleEscrowEvent(scheduleCreated(9n, 100));
    await handleEscrowEvent(scheduleEvent("funded", 9n, [u64(90n), u32(1)], 101));
    await handleEscrowEvent(scheduleEvent("cancel", 9n, [address(PAYER)], 102));
    await handleEscrowEvent(scheduleEvent("unknown", 9n, [u32(1)], 103));

    expect(store.schedules.get("9")).toMatchObject({ periodsFunded: 0n, cancelled: false, updatedLedger: 100n });
    expect(store.periods.size).toBe(0);
  });
});
