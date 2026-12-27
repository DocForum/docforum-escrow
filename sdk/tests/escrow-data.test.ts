import { describe, expect, it, vi } from "vitest";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { ArchivedEntryError, EscrowClient, NotFoundError, recentEscrowIds } from "../src/index.js";
import { decodeEscrowDataFromScVal, escrowDataKey, escrowLedgerKey } from "../src/escrow-data.js";

function field(name: string, value: xdr.ScVal): xdr.ScMapEntry {
  return new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(name),
    val: value,
  });
}

function legacyEscrowRecord() {
  const payer = Keypair.random().publicKey();
  const payee = Keypair.random().publicKey();
  const token = Keypair.random().publicKey();
  const releaser = Keypair.random().publicKey();
  // The 2026-10-20 testnet deployment predates `release_not_before`; its
  // get_escrow result is this map, with no field for it.
  const record = xdr.ScVal.scvMap([
    field("accepted_at", xdr.ScVal.scvVoid()),
    field("amount", nativeToScVal(1_000_000n, { type: "i128" })),
    field("condition_ref", nativeToScVal("legacy-layout", { type: "string" })),
    field("notify_payee", nativeToScVal(false, { type: "bool" })),
    field("payee", new Address(payee).toScVal()),
    field("payer", new Address(payer).toScVal()),
    field("refund_after", xdr.ScVal.scvVoid()),
    field("refund_to", new Address(payer).toScVal()),
    field("releasers", xdr.ScVal.scvVec([new Address(releaser).toScVal()])),
    field("requires_acceptance", nativeToScVal(false, { type: "bool" })),
    field("status", xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Released")])),
    field("threshold", nativeToScVal(1, { type: "u32" })),
    field("token", new Address(token).toScVal()),
  ]);
  return { record, payer, payee, token, releaser };
}

describe("get_escrow cross-version decoding", () => {
  it("decodes a deployment that predates release_not_before by field name", () => {
    const { record, payer, payee, token, releaser } = legacyEscrowRecord();

    const escrow = decodeEscrowDataFromScVal(record);

    expect(escrow.payer).toBe(payer);
    expect(escrow.payee).toBe(payee);
    expect(escrow.token).toBe(token);
    expect(escrow.amount).toBe(1_000_000n);
    expect(escrow.conditionRef).toBe("legacy-layout");
    expect(escrow.releasers).toEqual([releaser]);
    expect(escrow.threshold).toBe(1);
    expect(escrow.refundAfter).toBeUndefined();
    expect(escrow.releaseNotBefore).toBeUndefined();
    expect(escrow.notifyPayee).toBe(false);
    expect(escrow.refundTo).toBe(payer);
    expect(escrow.requiresAcceptance).toBe(false);
    expect(escrow.acceptedAt).toBeUndefined();
    expect(escrow.status).toBe("Released");
  });

  it("decodes acceptance fields, and defaults them on records that predate the gate", () => {
    const { record } = legacyEscrowRecord();
    const entries = record.map()!.map((entry) => {
      const key = entry.key().sym().toString();
      if (key === "accepted_at") return field(key, nativeToScVal(1_700_000_000n, { type: "u64" }));
      if (key === "requires_acceptance") return field(key, nativeToScVal(true, { type: "bool" }));
      return entry;
    });
    const accepted = decodeEscrowDataFromScVal(xdr.ScVal.scvMap(entries));
    expect(accepted.requiresAcceptance).toBe(true);
    expect(accepted.acceptedAt).toBe(1_700_000_000n);

    const withoutGate = xdr.ScVal.scvMap(
      record.map()!.filter((entry) => !["accepted_at", "requires_acceptance"].includes(entry.key().sym().toString())),
    );
    const legacy = decodeEscrowDataFromScVal(withoutGate);
    expect(legacy.requiresAcceptance).toBe(false);
    expect(legacy.acceptedAt).toBeUndefined();
  });

  it("keeps the protocol fee pair, and leaves it undefined when absent", () => {
    const { record } = legacyEscrowRecord();
    const feeRecipient = Keypair.random().publicKey();
    const withFee = decodeEscrowDataFromScVal(xdr.ScVal.scvMap([
      ...record.map()!,
      field("fee_bps", nativeToScVal(250, { type: "u32" })),
      field("fee_recipient", new Address(feeRecipient).toScVal()),
    ]));
    expect(withFee.feeBps).toBe(250);
    expect(withFee.feeRecipient).toBe(feeRecipient);

    const noFee = decodeEscrowDataFromScVal(xdr.ScVal.scvMap([
      ...record.map()!,
      field("fee_bps", xdr.ScVal.scvVoid()),
      field("fee_recipient", xdr.ScVal.scvVoid()),
    ]));
    for (const escrow of [noFee, decodeEscrowDataFromScVal(record)]) {
      expect(escrow.feeBps).toBeUndefined();
      expect(escrow.feeRecipient).toBeUndefined();
    }
  });

  it("falls back to name-based decoding when the generated spec mis-aligns a legacy record", async () => {
    const { record, payer } = legacyEscrowRecord();
    const layoutError = new TypeError(
      "Type [object Object] was not vec, but [object Object] is"
    );
    const fakeTx = {
      simulationData: { result: { retval: record } },
      get result(): never {
        throw layoutError;
      },
    };
    const client = Object.assign(
      new EscrowClient({
        contractId: Keypair.random().publicKey(),
        rpcUrl: "https://127.0.0.1:1",
      }),
      { contractClient: () => ({ get_escrow: async () => fakeTx }) }
    );

    const escrow = await client.getEscrow(4n);

    expect(escrow.refundTo).toBe(payer);
    expect(escrow.status).toBe("Released");
    expect(escrow.releaseNotBefore).toBeUndefined();
  });

  it("rethrows a decode failure when the result is not an escrow map", async () => {
    const layoutError = new TypeError("not an escrow record");
    const fakeTx = {
      simulationData: { result: { retval: xdr.ScVal.scvVoid() } },
      get result(): never {
        throw layoutError;
      },
    };
    const client = Object.assign(
      new EscrowClient({
        contractId: Keypair.random().publicKey(),
        rpcUrl: "https://127.0.0.1:1",
      }),
      { contractClient: () => ({ get_escrow: async () => fakeTx }) }
    );

    await expect(client.getEscrow(5n)).rejects.toBe(layoutError);
  });

  it("maps a contract error from a reclaimed escrow to its typed code", async () => {
    const fakeTx = {
      simulation: {
        id: "1",
        latestLedger: 1,
        events: [],
        _parsed: true,
        error: "HostError: Error(Contract, #1)",
      },
      simulationData: { result: undefined },
      get result(): never {
        throw new Error("");
      },
    };
    const client = Object.assign(
      new EscrowClient({
        contractId: Keypair.random().publicKey(),
        rpcUrl: "https://127.0.0.1:1",
      }),
      {
        contractClient: () => ({
          get_escrow: async () => fakeTx,
          get_status: async () => ({ result: { unwrap: () => ({ tag: "Cancelled" }) } }),
        }),
      }
    );

    await expect(client.getEscrow(6n)).rejects.toBeInstanceOf(NotFoundError);
    // Lifecycle preconditions report it as the call's own NotFunded error.
    await expect(client.accept({ escrowId: 6n, payee: Keypair.random() }))
      .rejects.toMatchObject({ code: "NotFunded" });
  });
});

describe("getEscrows (batched getLedgerEntries)", () => {
  it("pins DataKey::Escrow(id) encoding to Soroban's enum(Symbol, u64) persistent key", () => {
    const contractId = "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5";
    const key = escrowLedgerKey(contractId, 42n);
    const cd = key.contractData();

    expect(cd.durability().name).toBe("persistent");
    expect(Address.fromScAddress(cd.contract()).toString()).toBe(contractId);
    expect(cd.key().toXDR("base64")).toBe(
      escrowDataKey(42n).toXDR("base64"),
    );
    const vec = cd.key().vec()!;
    expect(vec).toHaveLength(2);
    expect(vec[0].sym().toString()).toBe("Escrow");
    expect(vec[1].u64().toString()).toBe("42");
  });

  it("returns an empty Map without calling RPC when given no ids", async () => {
    const getLedgerEntries = vi.fn();
    const client = Object.assign(
      new EscrowClient({
        contractId: "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5",
        rpcUrl: "https://127.0.0.1:1",
      }),
      {
        ensureNetworkVerified: vi.fn(async () => {}),
        rpc: { getLedgerEntries },
      },
    );

    const result = await client.getEscrows([]);
    expect(result.size).toBe(0);
    expect(getLedgerEntries).not.toHaveBeenCalled();
  });

  it("batches getLedgerEntries calls, decodes records, and returns undefined for missing ids", async () => {
    const contractId = "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5";
    const { record, payer, payee } = legacyEscrowRecord();
    const key1 = escrowLedgerKey(contractId, 1n);

    const getLedgerEntries = vi.fn(async (...keys: xdr.LedgerKey[]) => ({
      latestLedger: 1000,
      entries: keys
        .filter((k) => k.toXDR("base64") === key1.toXDR("base64"))
        .map((k) => ({
          key: k,
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: new xdr.ExtensionPoint(0),
              contract: Address.fromString(contractId).toScAddress(),
              key: escrowDataKey(1n),
              durability: xdr.ContractDataDurability.persistent(),
              val: record,
            }),
          ),
          liveUntilLedgerSeq: 2000,
        })),
    }));

    const client = Object.assign(
      new EscrowClient({ contractId, rpcUrl: "https://127.0.0.1:1" }),
      {
        ensureNetworkVerified: vi.fn(async () => {}),
        rpc: { getLedgerEntries },
      },
    );

    const result = await client.getEscrows([1n, 2n, 1n]);
    expect(getLedgerEntries).toHaveBeenCalledTimes(1);
    expect(Array.from(result.keys())).toEqual([1n, 2n]);
    expect(result.get(1n)?.payer).toBe(payer);
    expect(result.get(1n)?.payee).toBe(payee);
    expect(result.get(2n)).toBeUndefined();
  });

  it("throws ArchivedEntryError when an entry's liveUntilLedgerSeq is below latestLedger", async () => {
    const contractId = "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5";
    const { record } = legacyEscrowRecord();
    const key1 = escrowLedgerKey(contractId, 1n);

    const getLedgerEntries = vi.fn(async () => ({
      latestLedger: 1000,
      entries: [
        {
          key: key1,
          val: xdr.LedgerEntryData.contractData(
            new xdr.ContractDataEntry({
              ext: new xdr.ExtensionPoint(0),
              contract: Address.fromString(contractId).toScAddress(),
              key: escrowDataKey(1n),
              durability: xdr.ContractDataDurability.persistent(),
              val: record,
            }),
          ),
          liveUntilLedgerSeq: 999,
        },
      ],
    }));

    const client = Object.assign(
      new EscrowClient({ contractId, rpcUrl: "https://127.0.0.1:1" }),
      {
        ensureNetworkVerified: vi.fn(async () => {}),
        rpc: { getLedgerEntries },
      },
    );

    await expect(client.getEscrows([1n])).rejects.toThrow(ArchivedEntryError);
  });
});

describe("nextEscrowId and getRecentEscrows (issue #537)", () => {
  function offlineClient(overrides: Record<string, unknown>) {
    const client = new EscrowClient({
      contractId: "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5",
      rpcUrl: "https://127.0.0.1:1",
    });
    return Object.assign(client, {
      ensureNetworkVerified: vi.fn(async () => {}),
      ...overrides,
    });
  }

  it("computes the walked id window at every paging boundary", () => {
    // No escrows yet: the counter is zero, so there is nothing to walk.
    expect(recentEscrowIds(0n, 10)).toEqual([]);
    expect(recentEscrowIds(0n, 0)).toEqual([]);

    // Dense ids from 0: the full range walks newest-first.
    expect(recentEscrowIds(5n, 10)).toEqual([4n, 3n, 2n, 1n, 0n]);

    // A `before` bound is exclusive and clamps to the live counter.
    expect(recentEscrowIds(5n, 10, 99n)).toEqual([4n, 3n, 2n, 1n, 0n]);
    expect(recentEscrowIds(5n, 10, 3n)).toEqual([2n, 1n, 0n]);
    expect(recentEscrowIds(5n, 10, 0n)).toEqual([]);

    // `count` larger than the escrows that exist returns all of them.
    expect(recentEscrowIds(2n, 50)).toEqual([1n, 0n]);
    expect(recentEscrowIds(2n, 1)).toEqual([1n]);

    // Invalid arguments fail before any RPC call is made.
    expect(() => recentEscrowIds(5n, -1)).toThrow(RangeError);
    expect(() => recentEscrowIds(5n, 1.5)).toThrow(RangeError);
    expect(() => recentEscrowIds(5n, 1, -1n)).toThrow(RangeError);
  });

  it("nextEscrowId returns the contract counter as a bigint", async () => {
    const client = offlineClient({
      contractClient: () => ({
        next_escrow_id: async () => ({ result: 7n }),
      }),
    });

    expect(await client.nextEscrowId()).toBe(7n);
  });

  it("returns [] without reading records when the contract has no escrows", async () => {
    const getEscrows = vi.fn(async () => new Map());
    const client = offlineClient({
      contractClient: () => ({ next_escrow_id: async () => ({ result: 0n }) }),
      getEscrows,
    });

    expect(await client.getRecentEscrows(10)).toEqual([]);
    expect(getEscrows).not.toHaveBeenCalled();
  });

  it("walks ids newest-first and falls back to getStatus for reclaimed records", async () => {
    const contractId = "CAHQ4J3T23WSIBBG6SI6EAYR5Q2HIPKG5YMC4SMZBOTYA6MYK2VADEV5";
    const { record } = legacyEscrowRecord();

    const ledgerEntry = (id: bigint) => ({
      key: escrowLedgerKey(contractId, id),
      val: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: new xdr.ExtensionPoint(0),
          contract: Address.fromString(contractId).toScAddress(),
          key: escrowDataKey(id),
          durability: xdr.ContractDataDurability.persistent(),
          val: record,
        }),
      ),
      liveUntilLedgerSeq: 2000,
    });

    // Records exist for every id except 2, whose settlement reclaimed it. The
    // batch read maps returned entries back onto requested ids by key, so
    // supplying the live entries is enough.
    const liveIds = [4n, 3n, 1n, 0n];
    const getLedgerEntries = vi.fn(async () => ({
      latestLedger: 1000,
      entries: liveIds.map(ledgerEntry),
    }));

    const client = offlineClient({
      contractClient: () => ({
        next_escrow_id: async () => ({ result: 5n }),
        get_status: async ({ escrow_id }: { escrow_id: bigint }) => {
          if (escrow_id !== 2n) throw new Error(`unexpected get_status for ${escrow_id}`);
          return { result: { unwrap: () => ({ tag: "Released" }) } };
        },
      }),
      rpc: { getLedgerEntries },
    });

    const recent = await client.getRecentEscrows(10);

    expect(recent.map((entry) => entry.id)).toEqual([4n, 3n, 2n, 1n, 0n]);
    // The reclaimed id has no stored record, but its terminal status answers.
    expect(recent[2]).toEqual({ id: 2n, escrow: undefined, status: "Released" });
    // Funded ids carry the full decoded record plus its status.
    expect(recent[0].escrow?.conditionRef).toBe("legacy-layout");
    expect(recent[0].status).toBe("Released");
    expect(recent[1].escrow?.payer).toBe(recent[0].escrow?.payer);
    // One batched read covered the whole walked range.
    expect(getLedgerEntries).toHaveBeenCalledTimes(1);
  });

  it("bounds chunked reads in flight and preserves newest-first order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const getEscrows = vi.fn(async (ids: readonly bigint[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return new Map(ids.map((id) => [id, undefined]));
    });

    const client = offlineClient({
      contractClient: () => ({
        next_escrow_id: async () => ({ result: 6n }),
        get_status: async () => ({ result: { unwrap: () => ({ tag: "Funded" }) } }),
      }),
      getEscrows,
    });

    const recent = await client.getRecentEscrows(6, { chunkSize: 2, concurrency: 2 });

    expect(recent.map((entry) => entry.id)).toEqual([5n, 4n, 3n, 2n, 1n, 0n]);
    expect(getEscrows).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(2);
    for (const entry of recent) {
      expect(entry.status).toBe("Funded");
      expect(entry.escrow).toBeUndefined();
    }
  });
});
