import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import type { EscrowClient } from "../src/index.js";
import { FakeClock, FakeEscrowClient } from "../src/testing/fake-client.js";
import { registerEscrowConformanceSuite } from "./conformance.js";

// Compile-time check: FakeEscrowClient's method signatures stay drop-in compatible with EscrowClient.
type FakeClientSurface = Pick<
  EscrowClient,
  | "createEscrow"
  | "createPooledQuorumEscrow"
  | "getStatus"
  | "getEscrow"
  | "getPooled"
  | "release"
  | "refund"
  | "accept"
  | "cancel"
  | "topUp"
  | "transferPayee"
>;
const _fakeDropInCheck: FakeClientSurface = new FakeEscrowClient({ contractId: "CFakeContract" });
void _fakeDropInCheck;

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

describe("FakeEscrowClient pooled quorum creation (issue #535)", () => {
  const pooledQuorumParams = () => ({
    creator: payer,
    payee: "GPAYEE",
    token: "CTOKEN",
    fundingTarget: 1_000n,
    conditionRef: "fake-pooled-quorum",
    releasers: [releaser.publicKey(), stranger.publicKey()],
    threshold: 2,
    fundingDeadline: clock.now() + 600n,
  });

  it("creates and exposes the initial escrow and pooled funding settings", async () => {
    const fake = client();
    const params = pooledQuorumParams();
    const created = await fake.createPooledQuorumEscrow(params);

    expect(created).toEqual({ escrowId: 0n, txHash: "fake-tx-1" });
    expect(await fake.getEscrow(created.escrowId)).toMatchObject({
      payer: payer.publicKey(),
      payee: "GPAYEE",
      token: "CTOKEN",
      amount: 0n,
      conditionRef: "fake-pooled-quorum",
      releasers: [releaser.publicKey(), stranger.publicKey()],
      threshold: 2,
      status: "Funded",
    });
    expect(await fake.getPooled(created.escrowId)).toEqual({
      fundingTarget: 1_000n,
      fundingDeadline: params.fundingDeadline,
    });
  });

  it("validates the creation-only pool and releaser rules against its fake clock", async () => {
    const fake = client();
    await expect(fake.createPooledQuorumEscrow({ ...pooledQuorumParams(), fundingTarget: 0n }))
      .rejects.toMatchObject({ code: "InvalidAmount" });
    await expect(fake.createPooledQuorumEscrow({ ...pooledQuorumParams(), fundingDeadline: clock.now() }))
      .rejects.toMatchObject({ code: "InvalidFundingDeadline" });
    await expect(fake.createPooledQuorumEscrow({ ...pooledQuorumParams(), releasers: [], threshold: 1 }))
      .rejects.toMatchObject({ code: "InvalidThreshold" });
    await expect(fake.createPooledQuorumEscrow({ ...pooledQuorumParams(), threshold: 3 }))
      .rejects.toMatchObject({ code: "InvalidThreshold" });
    await expect(fake.createPooledQuorumEscrow({
      ...pooledQuorumParams(),
      releasers: [releaser.publicKey(), releaser.publicKey()],
    })).rejects.toMatchObject({ code: "DuplicateReleaser" });
  });

  it("does not report a standard escrow as pooled", async () => {
    const fake = client();
    const created = await fundedEscrow(fake);
    await expect(fake.getPooled(created.escrowId)).rejects.toMatchObject({ code: "NotPooled" });
  });
});

describe("FakeEscrowClient lifecycle amendments (issue #614)", () => {
  const payee = Keypair.random();
  const nextPayee = Keypair.random();

  async function createStandard(
    fake: FakeEscrowClient,
    overrides: Partial<Parameters<FakeEscrowClient["createEscrow"]>[0]> = {},
  ) {
    return fake.createEscrow({
      payer,
      payee: payee.publicKey(),
      token: "CTOKEN",
      amount: 500n,
      conditionRef: "lifecycle-test",
      releaser: releaser.publicKey(),
      ...overrides,
    });
  }

  describe("accept", () => {
    it("records acceptedAt from the fake clock and unlocks release", async () => {
      const localClock = new FakeClock(1_900_000_000n);
      const fake = new FakeEscrowClient({ contractId: "CFakeContract", clock: () => localClock.now() });
      const { escrowId } = await createStandard(fake, { requiresAcceptance: true });

      await expect(fake.release({ escrowId, caller: releaser })).rejects.toMatchObject({
        code: "AcceptanceRequired",
      });

      localClock.advanceBy(42);
      const { txHash } = await fake.accept({ escrowId, payee });

      expect(txHash).toBeTruthy();
      expect(await fake.getEscrow(escrowId)).toMatchObject({
        requiresAcceptance: true,
        acceptedAt: 1_900_000_042n,
        status: "Funded",
      });

      await fake.release({ escrowId, caller: releaser });
      expect(await fake.getStatus(escrowId)).toBe("Released");
    });

    it("rejects unknown ids, wrong callers, settled escrows, missing gates, and repeat calls", async () => {
      const fake = client();
      await expect(fake.accept({ escrowId: 999n, payee })).rejects.toMatchObject({ code: "NotFound" });

      const unconfigured = await createStandard(fake, { requiresAcceptance: false });
      await expect(fake.accept({ escrowId: unconfigured.escrowId, payee })).rejects.toMatchObject({
        code: "AcceptanceNotConfigured",
      });

      const gated = await createStandard(fake, { requiresAcceptance: true });
      await expect(fake.accept({ escrowId: gated.escrowId, payee: payer })).rejects.toMatchObject({
        code: "Unauthorized",
      });
      await expect(fake.accept({ escrowId: gated.escrowId, payee: stranger })).rejects.toMatchObject({
        code: "Unauthorized",
      });

      await fake.accept({ escrowId: gated.escrowId, payee });
      await expect(fake.accept({ escrowId: gated.escrowId, payee })).rejects.toMatchObject({
        code: "AlreadyAccepted",
      });

      const cancelled = await createStandard(fake, { requiresAcceptance: true });
      await fake.cancel({ escrowId: cancelled.escrowId, payer });
      await expect(fake.accept({ escrowId: cancelled.escrowId, payee })).rejects.toMatchObject({
        code: "NotFunded",
      });
      // The record is reclaimed, so there is no payee left to check the caller against.
      await expect(fake.accept({ escrowId: cancelled.escrowId, payee: stranger })).rejects.toMatchObject({
        code: "NotFunded",
      });
    });

    it("supports failNext for accept", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { requiresAcceptance: true });

      fake.failNext("accept", { kind: "timeout" });
      await expect(fake.accept({ escrowId, payee })).rejects.toMatchObject({ code: "Timeout" });

      fake.failNext("accept", { kind: "rpcError" });
      await expect(fake.accept({ escrowId, payee })).rejects.toMatchObject({ code: "RpcError" });

      fake.failNext("accept", { kind: "notFundedRace", winner: "Cancelled" });
      await expect(fake.accept({ escrowId, payee })).rejects.toMatchObject({ code: "NotFunded" });
      expect(await fake.getStatus(escrowId)).toBe("Cancelled");
    });
  });

  describe("cancel", () => {
    it("sets status to Cancelled before payee acceptance and blocks subsequent actions", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { requiresAcceptance: true });

      const { txHash } = await fake.cancel({ escrowId, payer });

      expect(txHash).toBeTruthy();
      expect(await fake.getStatus(escrowId)).toBe("Cancelled");
      await expect(fake.getEscrow(escrowId)).rejects.toMatchObject({ code: "NotFound" });
      await expect(fake.cancel({ escrowId, payer })).rejects.toMatchObject({ code: "NotFunded" });
      await expect(fake.release({ escrowId, caller: releaser })).rejects.toMatchObject({ code: "NotFunded" });
      await expect(fake.refund({ escrowId, caller: releaser })).rejects.toMatchObject({ code: "NotFunded" });
    });

    it("rejects unknown ids, pooled escrows, non-payers, settled escrows, missing gates, and accepted escrows", async () => {
      const fake = client();
      await expect(fake.cancel({ escrowId: 999n, payer })).rejects.toMatchObject({ code: "NotFound" });

      const pooled = await fake.createPooledQuorumEscrow({
        creator: payer,
        payee: payee.publicKey(),
        token: "CTOKEN",
        fundingTarget: 1_000n,
        conditionRef: "pooled-cancel",
        releasers: [releaser.publicKey()],
        threshold: 1,
        fundingDeadline: clock.now() + 600n,
      });
      await expect(fake.cancel({ escrowId: pooled.escrowId, payer })).rejects.toMatchObject({
        code: "NotSupportedForPooled",
      });

      const unconfigured = await createStandard(fake, { requiresAcceptance: false });
      await expect(fake.cancel({ escrowId: unconfigured.escrowId, payer })).rejects.toMatchObject({
        code: "AcceptanceNotConfigured",
      });

      const gated = await createStandard(fake, { requiresAcceptance: true });
      await expect(fake.cancel({ escrowId: gated.escrowId, payer: payee })).rejects.toMatchObject({
        code: "Unauthorized",
      });
      await expect(fake.cancel({ escrowId: gated.escrowId, payer: stranger })).rejects.toMatchObject({
        code: "Unauthorized",
      });

      await fake.accept({ escrowId: gated.escrowId, payee });
      await expect(fake.cancel({ escrowId: gated.escrowId, payer })).rejects.toMatchObject({
        code: "AlreadyAccepted",
      });

      const refunded = await createStandard(fake, { requiresAcceptance: true });
      await fake.refund({ escrowId: refunded.escrowId, caller: releaser });
      await expect(fake.cancel({ escrowId: refunded.escrowId, payer })).rejects.toMatchObject({
        code: "NotFunded",
      });
    });

    it("supports failNext for cancel", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { requiresAcceptance: true });

      fake.failNext("cancel", { kind: "timeout" });
      await expect(fake.cancel({ escrowId, payer })).rejects.toMatchObject({ code: "Timeout" });

      fake.failNext("cancel", { kind: "rpcError" });
      await expect(fake.cancel({ escrowId, payer })).rejects.toMatchObject({ code: "RpcError" });

      fake.failNext("cancel", { kind: "notFundedRace", winner: "Refunded" });
      await expect(fake.cancel({ escrowId, payer })).rejects.toMatchObject({ code: "NotFunded" });
      expect(await fake.getStatus(escrowId)).toBe("Refunded");
    });
  });

  describe("topUp", () => {
    it("adds positive amounts from the original payer", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { amount: 500n });

      const first = await fake.topUp({ escrowId, payer, amount: 250n });
      const second = await fake.topUp({ escrowId, payer, amount: 100n });

      expect(first.txHash).toBeTruthy();
      expect(second.txHash).toBeTruthy();
      expect((await fake.getEscrow(escrowId)).amount).toBe(850n);
    });

    it("rejects non-positive amounts, unknown ids, pooled escrows, non-payers, and settled escrows", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { amount: 500n });

      await expect(fake.topUp({ escrowId, payer, amount: 0n })).rejects.toMatchObject({
        code: "InvalidAmount",
      });
      await expect(fake.topUp({ escrowId, payer, amount: -10n })).rejects.toMatchObject({
        code: "InvalidAmount",
      });
      await expect(fake.topUp({ escrowId: 999n, payer, amount: 10n })).rejects.toMatchObject({
        code: "NotFound",
      });

      const pooled = await fake.createPooledQuorumEscrow({
        creator: payer,
        payee: payee.publicKey(),
        token: "CTOKEN",
        fundingTarget: 1_000n,
        conditionRef: "pooled-topup",
        releasers: [releaser.publicKey()],
        threshold: 1,
        fundingDeadline: clock.now() + 600n,
      });
      await expect(fake.topUp({ escrowId: pooled.escrowId, payer, amount: 10n })).rejects.toMatchObject({
        code: "NotSupportedForPooled",
      });

      await expect(fake.topUp({ escrowId, payer: payee, amount: 10n })).rejects.toMatchObject({
        code: "Unauthorized",
      });
      await expect(fake.topUp({ escrowId, payer: stranger, amount: 10n })).rejects.toMatchObject({
        code: "Unauthorized",
      });

      await fake.release({ escrowId, caller: releaser });
      await expect(fake.topUp({ escrowId, payer, amount: 10n })).rejects.toMatchObject({
        code: "NotFunded",
      });
    });

    it("supports failNext for topUp", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake);

      fake.failNext("topUp", { kind: "timeout" });
      await expect(fake.topUp({ escrowId, payer, amount: 50n })).rejects.toMatchObject({ code: "Timeout" });

      fake.failNext("topUp", { kind: "rpcError" });
      await expect(fake.topUp({ escrowId, payer, amount: 50n })).rejects.toMatchObject({ code: "RpcError" });

      fake.failNext("topUp", { kind: "notFundedRace", winner: "Released" });
      await expect(fake.topUp({ escrowId, payer, amount: 50n })).rejects.toMatchObject({ code: "NotFunded" });
      expect(await fake.getStatus(escrowId)).toBe("Released");
    });
  });

  describe("transferPayee", () => {
    it("updates payee, resets notifyPayee, and transfers authority to the new payee", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake, { notifyPayee: true, requiresAcceptance: true });

      const { txHash } = await fake.transferPayee({
        escrowId,
        currentPayee: payee,
        newPayee: nextPayee.publicKey(),
      });

      expect(txHash).toBeTruthy();
      expect(await fake.getEscrow(escrowId)).toMatchObject({
        payee: nextPayee.publicKey(),
        notifyPayee: false,
      });

      // Previous payee can no longer transfer or accept; new payee can.
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: stranger.publicKey() }),
      ).rejects.toMatchObject({ code: "Unauthorized" });
      await expect(fake.accept({ escrowId, payee })).rejects.toMatchObject({ code: "Unauthorized" });
      await fake.accept({ escrowId, payee: nextPayee });
      expect((await fake.getEscrow(escrowId)).acceptedAt).toBeDefined();
    });

    it("rejects unknown ids, non-payees, settled escrows, payer as newPayee, and contract id as newPayee", async () => {
      const fake = client();
      await expect(
        fake.transferPayee({ escrowId: 999n, currentPayee: payee, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "NotFound" });

      const { escrowId } = await createStandard(fake);
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payer, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "Unauthorized" });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: stranger, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "Unauthorized" });

      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: payer.publicKey() }),
      ).rejects.toMatchObject({ code: "InvalidNewPayee" });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: "CFakeContract" }),
      ).rejects.toMatchObject({ code: "InvalidNewPayee" });

      await fake.refund({ escrowId, caller: releaser });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: nextPayee.publicKey() }),
      // Settlement reclaims the record, and transfer_payee reads it directly.
      ).rejects.toMatchObject({ code: "NotFound" });
    });

    it("supports failNext for transferPayee", async () => {
      const fake = client();
      const { escrowId } = await createStandard(fake);

      fake.failNext("transferPayee", { kind: "timeout" });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "Timeout" });

      fake.failNext("transferPayee", { kind: "rpcError" });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "RpcError" });

      fake.failNext("transferPayee", { kind: "notFundedRace", winner: "Released" });
      await expect(
        fake.transferPayee({ escrowId, currentPayee: payee, newPayee: nextPayee.publicKey() }),
      ).rejects.toMatchObject({ code: "NotFunded" });
      expect(await fake.getStatus(escrowId)).toBe("Released");
    });
  });
});
