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
