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

describe("FakeEscrowClient contract fidelity (issue #613)", () => {
  it("reclaims settled escrow records on Released, Refunded, and Cancelled while getStatus keeps answering", async () => {
    const fake = client();
    const payeeKp = Keypair.random();

    const released = await fake.createEscrow({
      payer,
      payee: payeeKp.publicKey(),
      token: "CTOKEN",
      amount: 500n,
      conditionRef: "reclaim-release",
      releaser: releaser.publicKey(),
    });
    await fake.release({ escrowId: released.escrowId, caller: releaser });
    expect(await fake.getStatus(released.escrowId)).toBe("Released");
    await expect(fake.getEscrow(released.escrowId)).rejects.toMatchObject({ code: "NotFound" });
    await expect(fake.release({ escrowId: released.escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "NotFunded" });

    const refunded = await fake.createEscrow({
      payer,
      payee: payeeKp.publicKey(),
      token: "CTOKEN",
      amount: 300n,
      conditionRef: "reclaim-refund",
      releaser: releaser.publicKey(),
    });
    await fake.refund({ escrowId: refunded.escrowId, caller: releaser });
    expect(await fake.getStatus(refunded.escrowId)).toBe("Refunded");
    await expect(fake.getEscrow(refunded.escrowId)).rejects.toMatchObject({ code: "NotFound" });

    const cancelled = await fake.createEscrow({
      payer,
      payee: payeeKp.publicKey(),
      token: "CTOKEN",
      amount: 200n,
      conditionRef: "reclaim-cancel",
      releaser: releaser.publicKey(),
      requiresAcceptance: true,
    });
    await fake.cancel({ escrowId: cancelled.escrowId, payer });
    expect(await fake.getStatus(cancelled.escrowId)).toBe("Cancelled");
    await expect(fake.getEscrow(cancelled.escrowId)).rejects.toMatchObject({ code: "NotFound" });
  });

  it("enforces AcceptanceRequired on release until the payee accepts", async () => {
    const fake = client();
    const payeeKp = Keypair.random();
    const { escrowId } = await fake.createEscrow({
      payer,
      payee: payeeKp.publicKey(),
      token: "CTOKEN",
      amount: 500n,
      conditionRef: "acceptance-gate",
      releaser: releaser.publicKey(),
      requiresAcceptance: true,
    });

    await expect(fake.release({ escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "AcceptanceRequired" });
    expect(await fake.getStatus(escrowId)).toBe("Funded");

    await expect(fake.accept({ escrowId, payee: stranger }))
      .rejects.toMatchObject({ code: "Unauthorized" });
    await fake.accept({ escrowId, payee: payeeKp });
    expect((await fake.getEscrow(escrowId)).acceptedAt).toBe(clock.now());

    await expect(fake.accept({ escrowId, payee: payeeKp }))
      .rejects.toMatchObject({ code: "AlreadyAccepted" });
    await expect(fake.cancel({ escrowId, payer }))
      .rejects.toMatchObject({ code: "AlreadyAccepted" });

    await fake.release({ escrowId, caller: releaser });
    expect(await fake.getStatus(escrowId)).toBe("Released");
    expect(fake.getSettlement(escrowId)).toMatchObject({
      status: "Released",
      recipient: payeeKp.publicKey(),
      amount: 500n,
    });
  });

  it("enforces ReleaseTooEarly using the fake clock and validates releaseNotBefore on creation", async () => {
    const fake = client();
    const releaseNotBefore = clock.now() + 60n;
    const refundAfter = clock.now() + 120n;

    await expect(
      fake.createEscrow({
        payer,
        payee: "GPAYEE",
        token: "CTOKEN",
        amount: 500n,
        conditionRef: "invalid-rnb-past",
        releaser: releaser.publicKey(),
        releaseNotBefore: clock.now() - 1n,
      }),
    ).rejects.toMatchObject({ code: "InvalidReleaseNotBefore" });

    await expect(
      fake.createEscrow({
        payer,
        payee: "GPAYEE",
        token: "CTOKEN",
        amount: 500n,
        conditionRef: "invalid-rnb-after-refund",
        releaser: releaser.publicKey(),
        releaseNotBefore: refundAfter + 1n,
        refundAfter,
      }),
    ).rejects.toMatchObject({ code: "InvalidReleaseNotBefore" });

    const { escrowId } = await fake.createEscrow({
      payer,
      payee: "GPAYEE",
      token: "CTOKEN",
      amount: 500n,
      conditionRef: "time-locked-release",
      releaser: releaser.publicKey(),
      releaseNotBefore,
      refundAfter,
    });

    await expect(fake.release({ escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "ReleaseTooEarly" });

    clock.advanceBy(59);
    await expect(fake.release({ escrowId, caller: releaser }))
      .rejects.toMatchObject({ code: "ReleaseTooEarly" });

    clock.advanceBy(1);
    await fake.release({ escrowId, caller: releaser });
    expect(await fake.getStatus(escrowId)).toBe("Released");
  });

  it("allows voluntary payee refunds and records refundTo as the settlement recipient", async () => {
    const fake = client();
    const payeeKp = Keypair.random();
    const sponsorRefundTo = Keypair.random().publicKey();

    const { escrowId } = await fake.createEscrow({
      payer,
      payee: payeeKp.publicKey(),
      token: "CTOKEN",
      amount: 750n,
      conditionRef: "payee-voluntary-refund",
      releaser: releaser.publicKey(),
      refundTo: sponsorRefundTo,
    });

    await fake.refund({ escrowId, caller: payeeKp });

    expect(await fake.getStatus(escrowId)).toBe("Refunded");
    await expect(fake.getEscrow(escrowId)).rejects.toMatchObject({ code: "NotFound" });
    expect(fake.getSettlement(escrowId)).toEqual({
      escrowId,
      status: "Refunded",
      token: "CTOKEN",
      recipient: sponsorRefundTo,
      amount: 750n,
    });
  });
});
