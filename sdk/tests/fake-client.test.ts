import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { FakeClock, FakeEscrowClient } from "../src/testing/fake-client.js";
import { registerEscrowConformanceSuite } from "./conformance.js";

const clock = new FakeClock(1_800_000_000n);
const client = () => new FakeEscrowClient({ contractId: "CFakeContract", clock: () => clock.now() });
const payer = Keypair.random();
const releaser = Keypair.random();
const stranger = Keypair.random();

registerEscrowConformanceSuite("FakeEscrowClient conformance", () => ({
  client: new FakeEscrowClient({ contractId: "CFakeContract" }),
  payer,
  payee: "GPAYEE",
  token: "CTOKEN",
  releaser,
  stranger,
  amount: 500n,
  conditionRef: "fake-conformance",
}));

async function fundedEscrow(fake: FakeEscrowClient, refundAfter?: bigint) {
  return fake.createEscrow({
    payer,
    payee: "GPAYEE",
    token: "CTOKEN",
    amount: 500n,
    conditionRef: "test-record",
    releaser: releaser.publicKey(),
    refundAfter,
  });
}

describe("FakeEscrowClient contract behavior", () => {
  it("creates an escrow and exposes its status and full record", async () => {
    const fake = client();
    const { escrowId, txHash } = await fundedEscrow(fake, clock.now() + 120n);

    expect(txHash).toBe("fake-tx-1");
    expect(await fake.getStatus(escrowId)).toBe("Funded");
    expect(await fake.getEscrow(escrowId)).toMatchObject({
      payer: payer.publicKey(),
      payee: "GPAYEE",
      token: "CTOKEN",
      amount: 500n,
      conditionRef: "test-record",
      releasers: [releaser.publicKey()],
      threshold: 1,
      refundAfter: clock.now() + 120n,
      notifyPayee: false,
      status: "Funded",
    });
  });

  it("rejects invalid amounts and refund deadlines that are not in the future", async () => {
    const fake = client();
    const base = {
      payer, payee: "GPAYEE", token: "CTOKEN",
      conditionRef: "test-record", releaser: releaser.publicKey(),
    };

    await expect(fake.createEscrow({ ...base, amount: 0n })).rejects.toMatchObject({ code: "InvalidAmount" });
    await expect(fake.createEscrow({ ...base, amount: 1n, refundAfter: clock.now() }))
      .rejects.toMatchObject({ code: "InvalidRefundAfter" });
  });

  it("allows only the releaser to release and prevents a second settlement", async () => {
    const fake = client();
    const { escrowId } = await fundedEscrow(fake);

    await expect(fake.release({ escrowId, caller: stranger }))
      .rejects.toMatchObject({ code: "Unauthorized" });
    await fake.release({ escrowId, caller: releaser });
    expect(await fake.getStatus(escrowId)).toBe("Released");
    await expect(fake.refund({ escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "NotFunded" });
  });

  it("opens refund to any caller only after the deadline and keeps release available to the releaser", async () => {
    const fake = client();
    const deadline = clock.now() + 10n;
    const strangerRefund = await fundedEscrow(fake, deadline);
    const releaserRelease = await fundedEscrow(fake, deadline);

    await expect(fake.refund({ escrowId: strangerRefund.escrowId, caller: stranger }))
      .rejects.toMatchObject({ code: "Unauthorized" });
    clock.advanceBy(10);
    await fake.refund({ escrowId: strangerRefund.escrowId, caller: stranger });
    expect(await fake.getStatus(strangerRefund.escrowId)).toBe("Refunded");

    await fake.release({ escrowId: releaserRelease.escrowId, caller: releaser });
    expect(await fake.getStatus(releaserRelease.escrowId)).toBe("Released");
  });

  it("injects timeout, RPC failure, and a competing settlement race", async () => {
    const fake = client();
    const first = await fundedEscrow(fake);
    fake.failNext("getStatus", { kind: "timeout" });
    await expect(fake.getStatus(first.escrowId)).rejects.toMatchObject({
      code: "Timeout",
    });
    await expect(fake.getStatus(first.escrowId)).resolves.toBe("Funded");

    fake.failNext("getEscrow", { kind: "rpcError" });
    await expect(fake.getEscrow(first.escrowId)).rejects.toMatchObject({ code: "RpcError" });

    fake.failNext("release", { kind: "notFundedRace", winner: "Refunded" });
    await expect(fake.release({ escrowId: first.escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "NotFunded" });
    await expect(fake.getStatus(first.escrowId)).resolves.toBe("Refunded");
  });
});

describe("FakeEscrowClient unique creation (issue #469)", () => {
  const request = {
    payer,
    payee: "GPAYEE",
    token: "CTOKEN",
    amount: 500n,
    conditionRef: "fake-unique",
    releaser: releaser.publicKey(),
    unique: true as const,
  };

  it("returns the existing escrow for a repeated (payer, conditionRef), even after settlement", async () => {
    const fake = client();
    const first = await fake.createEscrow(request);
    expect(first).toEqual({ escrowId: first.escrowId, txHash: "fake-tx-1", existing: false });

    expect(await fake.createEscrow(request)).toEqual({
      escrowId: first.escrowId,
      txHash: undefined,
      existing: true,
      status: "Funded",
    });

    await fake.release({ escrowId: first.escrowId, caller: releaser });
    expect(await fake.createEscrow(request)).toMatchObject({ escrowId: first.escrowId, existing: true, status: "Released" });
  });

  it("scopes the index to the payer and ignores non-unique creations", async () => {
    const fake = client();
    const mine = await fake.createEscrow(request);
    const theirs = await fake.createEscrow({ ...request, payer: stranger });
    expect(theirs.existing).toBe(false);
    expect(theirs.escrowId).not.toBe(mine.escrowId);

    const { unique: _unique, ...plain } = request;
    const second = await fake.createEscrow(plain);
    expect(second.escrowId).not.toBe(mine.escrowId);
    expect("existing" in second).toBe(false);
  });
});

describe("FakeEscrowClient recent escrows (issue #537)", () => {
  async function fourEscrows(fake: FakeEscrowClient) {
    const created: bigint[] = [];
    for (let i = 0; i < 4; i += 1) {
      const { escrowId } = await fundedEscrow(fake);
      created.push(escrowId);
    }
    return created;
  }

  it("reports the id counter: zero before any escrow, then one past the newest", async () => {
    const fake = client();
    expect(await fake.nextEscrowId()).toBe(0n);

    await fundedEscrow(fake);
    expect(await fake.nextEscrowId()).toBe(1n);
  });

  it("returns the newest escrows first, even when count exceeds the escrows that exist", async () => {
    const fake = client();
    const ids = await fourEscrows(fake);

    const recent = await fake.getRecentEscrows(50);
    expect(recent.map((entry) => entry.id)).toEqual([3n, 2n, 1n, 0n]);
    expect(ids).toEqual([0n, 1n, 2n, 3n]);
    for (const entry of recent) {
      expect(entry.escrow).toMatchObject({ amount: 500n, conditionRef: "test-record" });
      expect(entry.status).toBe("Funded");
    }

    expect((await fake.getRecentEscrows(0)).length).toBe(0);
  });

  it("honours an exclusive before bound", async () => {
    const fake = client();
    await fourEscrows(fake);

    expect((await fake.getRecentEscrows(2, { before: 2n })).map((entry) => entry.id)).toEqual([1n, 0n]);
    expect((await fake.getRecentEscrows(5, { before: 99n })).map((entry) => entry.id))
      .toEqual([3n, 2n, 1n, 0n]);
    expect(await fake.getRecentEscrows(3, { before: 0n })).toEqual([]);
  });

  it("crosses settled ids: reclaimed records fall back to status, full records survive", async () => {
    const fake = client();
    const ids = await fourEscrows(fake);

    // Reclaim two records through opposite settlement paths.
    await fake.release({ escrowId: ids[0], caller: releaser });
    await fake.refund({ escrowId: ids[2], caller: releaser });

    // The fake now models the contract exactly: the record is gone, the
    // terminal status still answers.
    await expect(fake.getEscrow(ids[0])).rejects.toMatchObject({ code: "NotFound" });
    expect(await fake.getStatus(ids[0])).toBe("Released");
    expect(await fake.getStatus(ids[2])).toBe("Refunded");

    const recent = await fake.getRecentEscrows(4);
    expect(recent.map((entry) => entry.id)).toEqual([3n, 2n, 1n, 0n]);
    expect(recent[0]).toMatchObject({ id: 3n, status: "Funded" });
    expect(recent[0].escrow).toMatchObject({ amount: 500n });
    expect(recent[1]).toEqual({ id: 2n, escrow: undefined, status: "Refunded" });
    expect(recent[2].escrow).toMatchObject({ conditionRef: "test-record" });
    expect(recent[3]).toEqual({ id: 0n, escrow: undefined, status: "Released" });
  });
});
