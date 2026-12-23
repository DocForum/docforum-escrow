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
