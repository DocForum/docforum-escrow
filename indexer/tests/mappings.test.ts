import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import type { SorobanEvent } from "@subql/types-stellar";
import { SUBSCRIBED_TOPICS } from "../src/topics.js";
import {
  assertAllGoldenTopicsAccountedFor,
  listGoldenEventSnapshots,
  loadSnapshotEvents,
} from "./golden-snapshots.js";

// In-memory fakes for the generated SubQuery entities. The mapping imports them
// through src/entities, which is mocked here, so these tests need no codegen,
// database or network.
const store = vi.hoisted(() => ({
  escrows: new Map<string, Record<string, unknown>>(),
  contributions: new Map<string, Record<string, unknown>>(),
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
  class Contribution {
    id: string;
    escrowId!: bigint;
    contributor!: string;
    amount!: bigint;
    refunded!: boolean;
    updatedLedger!: bigint;
    lastEventId?: string;
    constructor(id: string, escrowId: bigint, contributor: string, amount: bigint, refunded: boolean, updatedLedger: bigint) {
      this.id = id;
      this.escrowId = escrowId;
      this.contributor = contributor;
      this.amount = amount;
      this.refunded = refunded;
      this.updatedLedger = updatedLedger;
    }
    static async get(id: string): Promise<Contribution | undefined> {
      const saved = store.contributions.get(id);
      if (!saved) return undefined;
      return Object.assign(new Contribution(id, 0n, "", 0n, false, 0n), saved);
    }
    async save(): Promise<void> {
      store.contributions.set(this.id, { ...this });
    }
  }
  return { Contribution, Escrow, EscrowEvent, RecurringSchedule, SchedulePeriod };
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

interface SnapshotV2Fields extends SnapshotFields {
  refundTo?: string;
  releaseNotBefore?: bigint | null;
  payees?: [string, number][];
  attester?: Uint8Array | null;
  spender?: string | null;
  extra?: xdr.ScVal[];
}

/** Builds a schema-2 `ESCROW` payload (issue #291, docs/adr/0017). */
function snapshotV2Value(fields: SnapshotV2Fields = {}, version = 2): xdr.ScVal {
  return vec([
    u32(version),
    vec([
      address(fields.payer ?? PAYER),
      address(fields.payee ?? PAYEE),
      address(TOKEN),
      i128(fields.amount ?? 1_000n),
      text("invoice-1"),
      symbol(fields.status ?? "Funded"),
    ]),
    vec([vec((fields.releasers ?? [RELEASER]).map(address)), u32(fields.threshold ?? 1)]),
    vec([fields.refundAfter == null ? none() : u64(fields.refundAfter), address(fields.refundTo ?? PAYER)]),
    vec([
      fields.releaseNotBefore == null ? none() : u64(fields.releaseNotBefore),
      bool(false),
      fields.acceptedAt == null ? none() : u64(fields.acceptedAt),
      bool(true),
    ]),
    vec((fields.payees ?? []).map(([who, bps]) => vec([address(who), u32(bps)]))),
    vec([address(OTHER_PAYEE), u32(25)]),
    fields.attester == null ? none() : xdr.ScVal.scvBytes(Buffer.from(fields.attester)),
    fields.spender == null ? none() : address(fields.spender),
    ...(fields.extra ?? []),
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
  store.contributions.clear();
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

  it("indexes the cancelled lifecycle action", async () => {
    await handleEscrowEvent(event(["ESCROW", "cancelled", 7n], snapshotValue({ status: "Cancelled" }), 125));

    expect(store.escrows.get("7")).toMatchObject({ status: "Cancelled", updatedLedger: 125n });
    expect(store.events.at(-1)).toMatchObject({ escrowId: 7n, action: "cancelled", ledger: 125n });
  });

  it("ignores unknown lifecycle actions and malformed payloads", async () => {
    await handleEscrowEvent(event(["ESCROW", "unknown-action", 3n], snapshotValue()));
    await handleEscrowEvent(event(["ESCROW", "created", 3n], vec([symbol("short")])));
    expect(store.escrows.size).toBe(0);
    expect(store.events).toHaveLength(0);
  });
});

describe("schema-2 ESCROW snapshots (issue #291)", () => {
  const SPONSOR = account();

  it("indexes every field, including refund_to and release_not_before", async () => {
    const attester = new Uint8Array(32).fill(0xab);
    await handleEscrowEvent(
      event(
        ["ESCROW", "created", 20n],
        snapshotV2Value({ refundTo: SPONSOR, refundAfter: 5_000n, releaseNotBefore: 2_000n, attester, spender: OTHER_PAYEE }),
      ),
    );

    expect(store.escrows.get("20")).toMatchObject({
      payer: PAYER,
      payee: PAYEE,
      token: TOKEN,
      amount: 1_000n,
      conditionRef: "invoice-1",
      releasers: [RELEASER],
      threshold: 1n,
      refundAfter: 5_000n,
      refundTo: SPONSOR,
      releaseNotBefore: 2_000n,
      notifyPayee: true,
      requiresAcceptance: false,
      feeRecipient: OTHER_PAYEE,
      feeBps: 25n,
      // An empty share list is the implied single full share to the payee.
      payees: [PAYEE],
      payeeBasisPoints: [10_000],
      attester: "ab".repeat(32),
      spender: OTHER_PAYEE,
      status: "Funded",
    });
    expect(store.events).toHaveLength(1);
  });

  it("keeps split payout shares in order", async () => {
    await handleEscrowEvent(
      event(["ESCROW", "created", 21n], snapshotV2Value({ payees: [[PAYEE, 6_000], [OTHER_PAYEE, 4_000]] })),
    );

    expect(store.escrows.get("21")).toMatchObject({
      payees: [PAYEE, OTHER_PAYEE],
      payeeBasisPoints: [6_000, 4_000],
      releaseNotBefore: undefined,
      attester: undefined,
      spender: undefined,
    });
  });

  it("ignores values a later schema appends", async () => {
    await handleEscrowEvent(event(["ESCROW", "created", 22n], snapshotV2Value({ extra: [u64(7n), bool(true)] })));

    expect(store.escrows.get("22")).toMatchObject({ refundTo: PAYER, status: "Funded" });
  });

  it("rejects an unknown schema version instead of guessing", async () => {
    await handleEscrowEvent(event(["ESCROW", "created", 23n], snapshotV2Value({}, 3)));

    expect(store.escrows.size).toBe(0);
    expect(store.events).toHaveLength(0);
  });

  it("rejects a schema-2 payload with a malformed group", async () => {
    const broken = vec([u32(2), vec([address(PAYER)]), vec([]), vec([]), vec([]), vec([]), vec([]), none()]);
    await handleEscrowEvent(event(["ESCROW", "created", 24n], broken));

    expect(store.escrows.size).toBe(0);
  });

  it("lets a schema-1 event update a record a schema-2 event created", async () => {
    await handleEscrowEvent(event(["ESCROW", "created", 25n], snapshotV2Value({ refundTo: SPONSOR }), 100));
    await handleEscrowEvent(event(["ESCROW", "released", 25n], snapshotValue({ status: "Released" }, { withFee: true }), 110));

    // Schema 1 carries no refund_to, so the stored value is kept.
    expect(store.escrows.get("25")).toMatchObject({ status: "Released", refundTo: SPONSOR, updatedLedger: 110n });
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

/**
 * Topics emitted by committed `golden_*_event.1.json` snapshots that the
 * indexer deliberately does not subscribe to in `indexer/project.ts`.
 * Every entry explains why the indexer ignores it; any other unsubscribed
 * golden topic fails the coverage check below.
 */
const DELIBERATELY_IGNORED_TOPICS: Readonly<Record<string, string>> = {
  // Contract-level emergency pause toggle; not tied to an Escrow or RecurringSchedule entity.
  paused: "Contract-level emergency pause state is not stored in Escrow or RecurringSchedule entities.",
  // Contract-level emergency unpause toggle; not tied to an Escrow or RecurringSchedule entity.
  unpaused: "Contract-level emergency unpause state is not stored in Escrow or RecurringSchedule entities.",
  // Voluntary payee refund publishes an ("ESCROW", "refunded", id) lifecycle snapshot right before
  // `payee_refunded`, so the Escrow entity is already updated to status Refunded.
  payee_refunded:
    "Voluntary payee refunds also emit an ESCROW/refunded lifecycle snapshot, which updates the Escrow entity.",
  // Streamed payout (issue #512). Escrow stores no withdrawn amount, and an ESCROW lifecycle
  // snapshot reports the settlement itself.
  withdrawn: "Streamed withdrawal amounts are not stored in Escrow entities.",
};

describe("contract golden snapshots (issue #615)", () => {
  it("fails if any golden_*_event snapshot emits a topic the indexer neither subscribes to nor explicitly ignores", () => {
    const files = listGoldenEventSnapshots();
    expect(files.length).toBeGreaterThan(0);

    const loaded = files.map((filename) => ({
      filename,
      events: loadSnapshotEvents(filename),
    }));

    assertAllGoldenTopicsAccountedFor(loaded, SUBSCRIBED_TOPICS, DELIBERATELY_IGNORED_TOPICS);
  });

  it("reports a clear error when a golden snapshot introduces an unsubscribed topic", () => {
    const unsubscribedEvent = event(["brand_new_event", 0n], vec([u32(1)]), 200);
    expect(() =>
      assertAllGoldenTopicsAccountedFor(
        [{ filename: "golden_brand_new_event.1.json", events: [unsubscribedEvent] }],
        SUBSCRIBED_TOPICS,
        DELIBERATELY_IGNORED_TOPICS,
      ),
    ).toThrow(/golden_brand_new_event\.1\.json.*brand_new_event/);
  });

  describe("lifecycle snapshots (one per committed action)", () => {
    // contracts/escrow/tests/events.rs currently commits lifecycle snapshots for
    // `created`, `released` and `refunded` (no test snapshot ends on `cancel`).
    it("indexes create_emits_one_event_with_correct_topic_and_payload.1.json (created)", async () => {
      const events = loadSnapshotEvents("create_emits_one_event_with_correct_topic_and_payload.1.json", { ledger: 200 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        escrowId: 0n,
        payer: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHK3M",
        payee: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAITA4",
        token: "CBEPDNVYXQGWB5YUBXKJWYJA7OXTZW5LFLNO5JRRGE6Z6C5OSUZPCCEL",
        amount: 300n,
        conditionRef: "opaque-ref",
        releasers: ["CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK3IM"],
        threshold: 1n,
        notifyPayee: false,
        requiresAcceptance: false,
        status: "Funded",
        updatedLedger: 200n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "created", ledger: 200n });
    });

    it("indexes release_emits_event_with_correct_topic_and_payload.1.json (released)", async () => {
      const events = loadSnapshotEvents("release_emits_event_with_correct_topic_and_payload.1.json", { ledger: 201 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        escrowId: 0n,
        amount: 300n,
        status: "Released",
        updatedLedger: 201n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "released", ledger: 201n });
    });

    it("indexes refund_emits_event_with_correct_topic_and_payload.1.json (refunded)", async () => {
      const events = loadSnapshotEvents("refund_emits_event_with_correct_topic_and_payload.1.json", { ledger: 202 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        escrowId: 0n,
        amount: 300n,
        status: "Refunded",
        updatedLedger: 202n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "refunded", ledger: 202n });
    });
  });

  describe("golden_*_event snapshots", () => {
    it("applies golden_accepted_event.1.json", async () => {
      seedEscrow(0n, { requiresAcceptance: true, acceptedAt: undefined, updatedLedger: 100n });
      const events = loadSnapshotEvents("golden_accepted_event.1.json", { ledger: 210 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        acceptedAt: 1_234n,
        updatedLedger: 210n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "accepted", ledger: 210n });
    });

    it("applies golden_top_up_event.1.json", async () => {
      seedEscrow(0n, { amount: 300n, updatedLedger: 100n });
      const events = loadSnapshotEvents("golden_top_up_event.1.json", { ledger: 211 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        amount: 500n,
        updatedLedger: 211n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "top_up", ledger: 211n });
    });

    it("applies golden_rotate_event.1.json", async () => {
      seedEscrow(0n, {
        releasers: ["CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAK3IM"],
        updatedLedger: 100n,
      });
      const events = loadSnapshotEvents("golden_rotate_event.1.json", { ledger: 212 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        releasers: ["CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5"],
        updatedLedger: 212n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "rotate", ledger: 212n });
    });

    it("applies golden_pay_xfer_event.1.json", async () => {
      seedEscrow(0n, {
        payee: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAITA4",
        updatedLedger: 100n,
      });
      const events = loadSnapshotEvents("golden_pay_xfer_event.1.json", { ledger: 213 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        payee: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARQG5",
        updatedLedger: 213n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "pay_xfer", ledger: 213n });
    });

    it("applies golden_contrib_event.1.json", async () => {
      seedEscrow(0n, { amount: 30n, updatedLedger: 100n });
      const events = loadSnapshotEvents("golden_contrib_event.1.json", { ledger: 214 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        amount: 55n,
        updatedLedger: 214n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "contrib", ledger: 214n });
    });

    it("applies golden_claimed_event.1.json", async () => {
      seedEscrow(0n, { amount: 55n, updatedLedger: 100n });
      const events = loadSnapshotEvents("golden_claimed_event.1.json", { ledger: 215 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.get("0")).toMatchObject({
        amount: 25n,
        updatedLedger: 215n,
      });
      expect(store.events.at(-1)).toMatchObject({ escrowId: 0n, action: "claimed", ledger: 215n });
    });

    it("applies the lifecycle snapshot in golden_payee_refunded_event.1.json and ignores payee_refunded", async () => {
      seedEscrow(0n, { amount: 300n, status: "Funded", updatedLedger: 100n });
      const events = loadSnapshotEvents("golden_payee_refunded_event.1.json", { ledger: 216 });
      expect(events).toHaveLength(2);

      for (const ev of events) {
        await handleEscrowEvent(ev);
      }

      expect(store.escrows.get("0")).toMatchObject({
        escrowId: 0n,
        amount: 300n,
        status: "Refunded",
        updatedLedger: 216n,
      });
      expect(store.events).toHaveLength(1);
      expect(store.events[0]).toMatchObject({ escrowId: 0n, action: "refunded", ledger: 216n });
    });

    it("ignores golden_paused_event.1.json without touching escrow records", async () => {
      const events = loadSnapshotEvents("golden_paused_event.1.json", { ledger: 217 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.size).toBe(0);
      expect(store.events).toHaveLength(0);
    });

    it("ignores golden_unpaused_event.1.json without touching escrow records", async () => {
      const events = loadSnapshotEvents("golden_unpaused_event.1.json", { ledger: 218 });
      expect(events).toHaveLength(1);

      await handleEscrowEvent(events[0]);

      expect(store.escrows.size).toBe(0);
      expect(store.events).toHaveLength(0);
    });
  });
});

describe("pooled contributions", () => {
  it("accumulates repeat contributions from the same payer", async () => {
    seedEscrow(20n, { amount: 0n });

    await handleEscrowEvent(partial("contrib", 20n, [address(PAYER), i128(300n), i128(300n)], 101));
    await handleEscrowEvent(partial("contrib", 20n, [address(PAYER), i128(200n), i128(500n)], 102));

    expect(store.contributions.get(`20-${PAYER}`)).toMatchObject({
      escrowId: 20n,
      contributor: PAYER,
      amount: 500n,
      refunded: false,
      updatedLedger: 102n,
    });
  });

  it("keeps one record per contributor and sums them to the escrow amount", async () => {
    seedEscrow(21n, { amount: 0n });

    await handleEscrowEvent(partial("contrib", 21n, [address(PAYER), i128(300n), i128(300n)], 101));
    await handleEscrowEvent(partial("contrib", 21n, [address(OTHER_PAYEE), i128(450n), i128(750n)], 102));

    const total = [...store.contributions.values()].reduce((sum, item) => sum + (item.amount as bigint), 0n);
    expect(store.contributions.size).toBe(2);
    expect(total).toBe(750n);
    expect(total).toBe(store.escrows.get("21")?.amount);
  });

  it("marks only the claiming contributor refunded", async () => {
    seedEscrow(22n, { amount: 750n });

    await handleEscrowEvent(partial("contrib", 22n, [address(PAYER), i128(300n), i128(300n)], 101));
    await handleEscrowEvent(partial("contrib", 22n, [address(OTHER_PAYEE), i128(450n), i128(750n)], 102));
    await handleEscrowEvent(partial("claimed", 22n, [address(PAYER), i128(300n)], 103));

    expect(store.contributions.get(`22-${PAYER}`)).toMatchObject({
      amount: 300n,
      refunded: true,
      updatedLedger: 103n,
    });
    expect(store.contributions.get(`22-${OTHER_PAYEE}`)).toMatchObject({
      amount: 450n,
      refunded: false,
      updatedLedger: 102n,
    });
  });

  it("does not double-count a replayed contribution event", async () => {
    seedEscrow(23n, { amount: 0n });
    const contributed = partial("contrib", 23n, [address(PAYER), i128(300n), i128(300n)], 101);

    await handleEscrowEvent(contributed);
    await handleEscrowEvent(contributed);

    expect(store.contributions.get(`23-${PAYER}`)).toMatchObject({ amount: 300n, updatedLedger: 101n });
    expect(store.escrows.get("23")).toMatchObject({ amount: 300n });
  });

  it("never lets an older contribution overwrite a newer one", async () => {
    seedEscrow(24n, { amount: 0n });
    store.contributions.set(`24-${PAYER}`, {
      id: `24-${PAYER}`,
      escrowId: 24n,
      contributor: PAYER,
      amount: 900n,
      refunded: false,
      updatedLedger: 200n,
    });

    await handleEscrowEvent(partial("contrib", 24n, [address(PAYER), i128(100n), i128(900n)], 150));

    expect(store.contributions.get(`24-${PAYER}`)).toMatchObject({ amount: 900n, updatedLedger: 200n });
  });

  it("skips contributions for escrows created before the start ledger", async () => {
    await handleEscrowEvent(partial("contrib", 99n, [address(PAYER), i128(100n), i128(100n)]));

    expect(store.contributions.size).toBe(0);
    expect(store.escrows.size).toBe(0);
  });
});

describe("settled and refund_deadline_extended (issue #593)", () => {
  const mapEntry = (name: string, value: xdr.ScVal) =>
    new xdr.ScMapEntry({ key: symbol(name), val: value });
  const extensionPayload = (oldDeadline: bigint, newDeadline: bigint) =>
    xdr.ScVal.scvMap([mapEntry("old_deadline", u64(oldDeadline)), mapEntry("new_deadline", u64(newDeadline))]);

  it("applies settled: status Released plus the recorded payee/payer split", async () => {
    seedEscrow(20n, { amount: 1_000n });

    await handleEscrowEvent(partial("settled", 20n, [i128(600n), i128(400n)], 104));

    expect(store.escrows.get("20")).toMatchObject({
      status: "Released",
      amount: 1_000n,
      payeeAmount: 600n,
      payerAmount: 400n,
      updatedLedger: 104n,
    });
    expect(store.events.at(-1)).toMatchObject({
      action: "settled",
      escrowId: 20n,
      ledger: 104n,
      payeeAmount: 600n,
      payerAmount: 400n,
    });
  });

  it("applies refund_deadline_extended's new_deadline to refundAfter", async () => {
    seedEscrow(21n, { refundAfter: 1_700_000_000n });

    await handleEscrowEvent(
      event(["refund_deadline_extended", 21n], extensionPayload(1_700_000_000n, 1_700_086_400n), 105),
    );

    expect(store.escrows.get("21")).toMatchObject({
      refundAfter: 1_700_086_400n,
      updatedLedger: 105n,
    });
    expect(store.events.at(-1)).toMatchObject({ action: "refund_deadline_extended", escrowId: 21n });
  });

  it("a replayed older settled event is recorded but cannot reopen or overwrite state", async () => {
    seedEscrow(22n, { status: "Released", payeeAmount: 600n, payerAmount: 400n, updatedLedger: 200n });

    await handleEscrowEvent(partial("settled", 22n, [i128(111n), i128(222n)], 150));

    expect(store.escrows.get("22")).toMatchObject({
      status: "Released",
      payeeAmount: 600n,
      payerAmount: 400n,
      updatedLedger: 200n,
    });
    expect(store.events.at(-1)).toMatchObject({ action: "settled", ledger: 150n });
  });

  it("ignores malformed settled and extension payloads without touching the record", async () => {
    seedEscrow(23n, { refundAfter: 1_700_000_000n });

    await handleEscrowEvent(partial("settled", 23n, [i128(500n)], 106));
    await handleEscrowEvent(
      event(["refund_deadline_extended", 23n], xdr.ScVal.scvMap([mapEntry("old_deadline", u64(1_700_000_000n))]), 107),
    );
    await handleEscrowEvent(event(["refund_deadline_extended", 23n], vec([symbol("not_a_map")]), 108));

    expect(store.escrows.get("23")).toMatchObject({
      status: "Funded",
      refundAfter: 1_700_000_000n,
      updatedLedger: 100n,
    });
    expect(store.events).toHaveLength(0);
  });

  it("skips settled and extension events for escrows created before the start ledger", async () => {
    await expect(
      handleEscrowEvent(partial("settled", 98n, [i128(1n), i128(2n)])),
    ).resolves.toBeUndefined();
    await expect(
      handleEscrowEvent(event(["refund_deadline_extended", 98n], extensionPayload(1n, 2n))),
    ).resolves.toBeUndefined();
    expect(store.escrows.size).toBe(0);
    expect(store.events).toHaveLength(0);
  });
});
