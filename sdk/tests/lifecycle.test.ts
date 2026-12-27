// Offline tests for the lifecycle amendment methods (issue #84): topUp,
// accept, cancel, their client-side precondition checks, the
// prepare → sign → submit flow for parties on different machines, and the
// waitForStatus settlement-confirmation helper (issue #368).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  EscrowClient,
  EscrowPreconditionError,
  NotFoundError,
  PREPARED_AUTH_TTL_LEDGERS,
  WaitTimeoutError,
  type Escrow,
  type EscrowStatus,
  type PreparedLifecycleCall,
} from "../src/index.js";

const payer = Keypair.random();
const payee = Keypair.random();
const releaser = Keypair.random();

function escrow(overrides: Partial<Escrow> = {}): Escrow {
  return {
    payer: payer.publicKey(),
    payee: payee.publicKey(),
    token: Keypair.random().publicKey(),
    amount: 100n,
    conditionRef: "ref",
    releasers: [releaser.publicKey()],
    threshold: 1,
    notifyPayee: false,
    refundTo: payer.publicKey(),
    requiresAcceptance: true,
    status: "Funded",
    ...overrides,
  };
}

function makeClient(fakes: Record<string, unknown>): EscrowClient {
  return Object.assign(
    new EscrowClient({ contractId: Keypair.random().publicKey(), rpcUrl: "https://127.0.0.1:1" }),
    fakes,
  );
}

/** A fake AssembledTransaction whose `send()` reports `hash`. */
function sendableTx(hash = "hash1", pending: string[] = []) {
  const unwrap = vi.fn();
  return {
    isReadCall: false,
    needsNonInvokerSigningBy: vi.fn(() => [...pending]),
    signAuthEntries: vi.fn(async () => {}),
    sign: vi.fn(async () => {}),
    send: vi.fn(async () => ({ result: { unwrap }, sendTransactionResponse: { hash } })),
    unwrap,
  };
}

async function expectPrecondition(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(EscrowPreconditionError);
  expect((error as EscrowPreconditionError).code).toBe(code);
}

describe("topUp", () => {
  it("calls top_up as the payer and returns the hash", async () => {
    const tx = sendableTx("topup-hash");
    const top_up = vi.fn(async () => tx);
    const client = makeClient({
      getEscrow: async () => escrow({ requiresAcceptance: false }),
      contractClient: () => ({ top_up }),
    });

    const result = await client.topUp({ escrowId: 4n, payer, amount: 25n });

    expect(result.txHash).toBe("topup-hash");
    expect(top_up).toHaveBeenCalledWith({ escrow_id: 4n, payer: payer.publicKey(), amount: 25n });
    expect(tx.unwrap).toHaveBeenCalledTimes(1);
  });

  it.each([0n, -1n])("rejects amount %s before any network call", async (amount) => {
    const client = makeClient({
      getEscrow: () => {
        throw new Error("must not reach the network");
      },
    });
    await expectPrecondition(client.topUp({ escrowId: 1n, payer, amount }), "InvalidAmount");
  });

  it("rejects a top-up from someone other than the payer", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(
      client.topUp({ escrowId: 1n, payer: Keypair.random(), amount: 1n }),
      "Unauthorized",
    );
  });

  it.each(["Released", "Refunded", "Cancelled"] as const)("rejects a %s escrow", async (status) => {
    const client = makeClient({ getEscrow: async () => escrow({ status }) });
    await expectPrecondition(client.topUp({ escrowId: 1n, payer, amount: 1n }), "NotFunded");
  });

  it("skips the read when checkPreconditions is false", async () => {
    const getEscrow = vi.fn();
    const client = makeClient({ getEscrow, contractClient: () => ({ top_up: async () => sendableTx() }) });
    await client.topUp({ escrowId: 1n, payer, amount: 1n, checkPreconditions: false });
    expect(getEscrow).not.toHaveBeenCalled();
  });
});

describe("accept", () => {
  it("calls accept as the payee", async () => {
    const accept = vi.fn(async () => sendableTx("accept-hash"));
    const client = makeClient({ getEscrow: async () => escrow(), contractClient: () => ({ accept }) });

    const result = await client.accept({ escrowId: 9n, payee });

    expect(result.txHash).toBe("accept-hash");
    expect(accept).toHaveBeenCalledWith({ escrow_id: 9n, payee: payee.publicKey() });
  });

  it("rejects a caller who is not the payee", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(client.accept({ escrowId: 1n, payee: payer }), "Unauthorized");
  });

  it("rejects an escrow without the acceptance gate", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ requiresAcceptance: false }) });
    await expectPrecondition(client.accept({ escrowId: 1n, payee }), "AcceptanceNotConfigured");
  });

  it("rejects a second acceptance", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ acceptedAt: 1_700_000_000n }) });
    await expectPrecondition(client.accept({ escrowId: 1n, payee }), "AlreadyAccepted");
  });

  it("checks the caller before the status, like the contract", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ status: "Released" }) });
    await expectPrecondition(client.accept({ escrowId: 1n, payee: payer }), "Unauthorized");
  });
});

describe("transferPayee", () => {
  const newPayee = Keypair.random();

  it("calls transfer_payee as the current payee", async () => {
    const transfer_payee = vi.fn(async () => sendableTx("transfer-hash"));
    const client = makeClient({ getEscrow: async () => escrow(), contractClient: () => ({ transfer_payee }) });

    const result = await client.transferPayee({
      escrowId: 7n,
      currentPayee: payee,
      newPayee: newPayee.publicKey(),
    });

    expect(result.txHash).toBe("transfer-hash");
    expect(transfer_payee).toHaveBeenCalledWith({
      escrow_id: 7n,
      current_payee: payee.publicKey(),
      new_payee: newPayee.publicKey(),
    });
  });

  it("accepts a SEP-43 signer for the current payee", async () => {
    const transfer_payee = vi.fn(async () => sendableTx());
    const signer = { address: payee.publicKey() };
    const client = makeClient({ getEscrow: async () => escrow(), contractClient: () => ({ transfer_payee }) });

    await client.transferPayee({ escrowId: 1n, currentPayee: signer as never, newPayee: newPayee.publicKey() });

    expect(transfer_payee).toHaveBeenCalledWith({
      escrow_id: 1n,
      current_payee: payee.publicKey(),
      new_payee: newPayee.publicKey(),
    });
  });

  it("rejects a caller who is not the current payee", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(
      client.transferPayee({ escrowId: 1n, currentPayee: payer, newPayee: newPayee.publicKey() }),
      "Unauthorized",
    );
  });

  it.each(["Released", "Refunded", "Cancelled"] as const)("rejects a %s escrow", async (status) => {
    const client = makeClient({ getEscrow: async () => escrow({ status }) });
    await expectPrecondition(
      client.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: newPayee.publicKey() }),
      "NotFunded",
    );
  });

  it("rejects the payer as the new payee, like the contract", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(
      client.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: payer.publicKey() }),
      "InvalidNewPayee",
    );
  });

  it("rejects the contract id as the new payee, like the contract", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(
      client.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: client.contractId }),
      "InvalidNewPayee",
    );
  });

  it("checks caller, then status, then new payee, like the contract", async () => {
    const wrongCaller = makeClient({ getEscrow: async () => escrow({ status: "Released" }) });
    await expectPrecondition(
      wrongCaller.transferPayee({ escrowId: 1n, currentPayee: payer, newPayee: payer.publicKey() }),
      "Unauthorized",
    );
    const wrongStatus = makeClient({ getEscrow: async () => escrow({ status: "Refunded" }) });
    await expectPrecondition(
      wrongStatus.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: payer.publicKey() }),
      "NotFunded",
    );
  });

  it("works on escrows without the acceptance gate or after acceptance", async () => {
    const transfer_payee = vi.fn(async () => sendableTx());
    const noGate = makeClient({
      getEscrow: async () => escrow({ requiresAcceptance: false }),
      contractClient: () => ({ transfer_payee }),
    });
    await noGate.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: newPayee.publicKey() });

    const accepted = makeClient({
      getEscrow: async () => escrow({ acceptedAt: 1_700_000_000n }),
      contractClient: () => ({ transfer_payee }),
    });
    await accepted.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: newPayee.publicKey() });
    expect(transfer_payee).toHaveBeenCalledTimes(2);
  });

  it("skips the read when checkPreconditions is false", async () => {
    const getEscrow = vi.fn();
    const client = makeClient({ getEscrow, contractClient: () => ({ transfer_payee: async () => sendableTx() }) });
    await client.transferPayee({
      escrowId: 1n,
      currentPayee: payee,
      newPayee: payer.publicKey(),
      checkPreconditions: false,
    });
    expect(getEscrow).not.toHaveBeenCalled();
  });

  it("names the method in the error", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ status: "Cancelled" }) });
    await expect(
      client.transferPayee({ escrowId: 1n, currentPayee: payee, newPayee: newPayee.publicKey() }),
    ).rejects.toThrow(/^transfer_payee: /);
  });
});

describe("extendRefundAfter", () => {
  const currentDeadline = 2_000n;
  const newDeadline = 3_000n;

  function extendable(overrides: Partial<Escrow> = {}) {
    return escrow({ requiresAcceptance: false, refundAfter: currentDeadline, ...overrides });
  }

  it("calls extend_refund_after with the payer and releaser and returns the hash", async () => {
    const extend_refund_after = vi.fn(async () => sendableTx("extend-hash"));
    const client = makeClient({
      getEscrow: async () => extendable(),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
      contractClient: () => ({ extend_refund_after }),
    });

    const result = await client.extendRefundAfter({
      escrowId: 8n,
      newDeadline,
      payer,
      releaser,
    });

    expect(result.txHash).toBe("extend-hash");
    expect(extend_refund_after).toHaveBeenCalledWith({ escrow_id: 8n, new_deadline: newDeadline });
  });

  it("signs the releaser's auth entry when the payer and releaser differ", async () => {
    const tx = sendableTx("extend-hash", [releaser.publicKey()]);
    const extend_refund_after = vi.fn(async () => tx);
    const client = makeClient({
      getEscrow: async () => extendable(),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
      contractClient: () => ({ extend_refund_after }),
    });

    await client.extendRefundAfter({ escrowId: 8n, newDeadline, payer, releaser });

    expect(tx.signAuthEntries).toHaveBeenCalledTimes(1);
  });

  it("rejects an escrow without a refund deadline", async () => {
    const client = makeClient({ getEscrow: async () => extendable({ refundAfter: undefined }) });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer, releaser }),
      "InvalidRefundExtension",
    );
  });

  it("rejects a new deadline that is not later than the current one", async () => {
    const client = makeClient({ getEscrow: async () => extendable() });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline: currentDeadline, payer, releaser }),
      "InvalidRefundExtension",
    );
  });

  it("rejects an already-passed refund deadline", async () => {
    const client = makeClient({
      getEscrow: async () => extendable(),
      getLedgerTime: async () => ({ closeTime: currentDeadline, sequence: 1, offsetMs: 0 }),
    });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer, releaser }),
      "InvalidRefundExtension",
    );
  });

  it("rejects a quorum escrow", async () => {
    const client = makeClient({
      getEscrow: async () => extendable({ threshold: 2 }),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
    });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer, releaser }),
      "ThresholdNotMet",
    );
  });

  it("rejects a payer or releaser that is not the escrow's party", async () => {
    const client = makeClient({
      getEscrow: async () => extendable(),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
    });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer: Keypair.random(), releaser }),
      "Unauthorized",
    );
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer, releaser: Keypair.random() }),
      "Unauthorized",
    );
  });

  it("rejects a settled escrow", async () => {
    const client = makeClient({ getEscrow: async () => extendable({ status: "Released" }) });
    await expectPrecondition(
      client.extendRefundAfter({ escrowId: 1n, newDeadline, payer, releaser }),
      "NotFunded",
    );
  });

  it("skips the read when checkPreconditions is false", async () => {
    const getEscrow = vi.fn();
    const client = makeClient({
      getEscrow,
      contractClient: () => ({ extend_refund_after: async () => sendableTx() }),
    });
    await client.extendRefundAfter({
      escrowId: 1n,
      newDeadline,
      payer,
      releaser,
      checkPreconditions: false,
    });
    expect(getEscrow).not.toHaveBeenCalled();
  });
});

describe("cancel", () => {
  it("calls cancel as the payer", async () => {
    const cancel = vi.fn(async () => sendableTx("cancel-hash"));
    const client = makeClient({ getEscrow: async () => escrow(), contractClient: () => ({ cancel }) });

    const result = await client.cancel({ escrowId: 2n, payer });

    expect(result.txHash).toBe("cancel-hash");
    expect(cancel).toHaveBeenCalledWith({ escrow_id: 2n, payer: payer.publicKey() });
  });

  it("rejects cancel after the payee accepted", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ acceptedAt: 5n }) });
    await expectPrecondition(client.cancel({ escrowId: 1n, payer }), "AlreadyAccepted");
  });

  it("rejects cancel without the acceptance gate", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ requiresAcceptance: false }) });
    await expectPrecondition(client.cancel({ escrowId: 1n, payer }), "AcceptanceNotConfigured");
  });

  it("rejects cancel by the payee", async () => {
    const client = makeClient({ getEscrow: async () => escrow() });
    await expectPrecondition(client.cancel({ escrowId: 1n, payer: payee }), "Unauthorized");
  });

  it("names the method in the error", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ status: "Refunded" }) });
    await expect(client.cancel({ escrowId: 1n, payer })).rejects.toThrow(/^cancel: /);
  });
});

/**
 * A fake AssembledTransaction that serializes to JSON and tracks which
 * auth entries are still unsigned, like the real one.
 */
function fakeAssembled(method: string, pending: string[]) {
  const state = { method, pending: [...pending] };
  const tx = {
    isReadCall: false,
    needsNonInvokerSigningBy: () => [...state.pending],
    toJSON: () => JSON.stringify(state),
    signAuthEntries: vi.fn(async ({ signAuthEntry }: { signAuthEntry: Keypair }) => {
      state.pending = state.pending.filter((a) => a !== signAuthEntry.publicKey());
    }),
  };
  return tx;
}

/** Restores a fake transaction from JSON, as `txFromJSON` would. */
function fakeFromJSON(json: string, sent: { hash: string; unwrap: ReturnType<typeof vi.fn> }) {
  const state = JSON.parse(json) as { method: string; pending: string[] };
  const restored = fakeAssembled(state.method, state.pending);
  return {
    ...restored,
    signAndSend: vi.fn(async () => ({ result: { unwrap: sent.unwrap }, sendTransactionResponse: { hash: sent.hash } })),
  };
}

describe("prepare → sign → submit", () => {
  const relayer = Keypair.random();
  const sent = { hash: "relayed-hash", unwrap: vi.fn() };

  function flowClient(pending: string[]) {
    return makeClient({
      getEscrow: async () => escrow({ requiresAcceptance: false }),
      rpc: { getLatestLedger: async () => ({ sequence: 1000 }) },
      contractClientForAddress: () => ({
        top_up: async () => fakeAssembled("top_up", pending),
        txFromJSON: (json: string) => fakeFromJSON(json, sent),
      }),
      contractClient: () => ({ txFromJSON: (json: string) => fakeFromJSON(json, sent) }),
    });
  }

  it("prepares a portable call listing the parties still to sign", async () => {
    const client = flowClient([payer.publicKey()]);
    const prepared = await client.prepareLifecycleCall({
      call: { method: "top_up", escrowId: 3n, payer: payer.publicKey(), amount: 10n },
      source: relayer.publicKey(),
    });

    expect(prepared.method).toBe("top_up");
    expect(prepared.source).toBe(relayer.publicKey());
    expect(prepared.pendingSigners).toEqual([payer.publicKey()]);
    expect(prepared.expiresAtLedger).toBe(1000 + PREPARED_AUTH_TTL_LEDGERS);
    // Survives a round trip through JSON, i.e. another process.
    expect(JSON.parse(JSON.stringify(prepared))).toEqual(prepared);
  });

  it("runs the flow with each party in its own client instance", async () => {
    const coSigner = Keypair.random();
    const pending = [payer.publicKey(), coSigner.publicKey()];

    // Machine A: the relayer prepares.
    const prepared = await flowClient(pending).prepareLifecycleCall({
      call: { method: "top_up", escrowId: 3n, payer: payer.publicKey(), amount: 10n },
      source: relayer.publicKey(),
      ttlLedgers: 20,
    });
    expect(prepared.expiresAtLedger).toBe(1020);

    // Machines B and C: each signer signs only its own auth entry.
    const afterPayer = await flowClient(pending).signLifecycleCall(JSON.parse(JSON.stringify(prepared)), payer);
    expect(afterPayer.pendingSigners).toEqual([coSigner.publicKey()]);
    await expect(flowClient(pending).submitLifecycleCall(afterPayer, relayer)).rejects.toThrow(/Still waiting/);

    const afterBoth = await flowClient(pending).signLifecycleCall(afterPayer, coSigner);
    expect(afterBoth.pendingSigners).toEqual([]);

    // Back on machine A: submit.
    const result = await flowClient(pending).submitLifecycleCall(afterBoth, relayer, "top_up");
    expect(result.txHash).toBe("relayed-hash");
    expect(sent.unwrap).toHaveBeenCalled();
  });

  it("refuses to sign for an address that has nothing pending", async () => {
    const client = flowClient([payer.publicKey()]);
    const prepared = await client.prepareLifecycleCall({
      call: { method: "top_up", escrowId: 3n, payer: payer.publicKey(), amount: 10n },
      source: relayer.publicKey(),
    });
    await expect(client.signLifecycleCall(prepared, Keypair.random())).rejects.toThrow(/no pending authorization/);
  });

  it("refuses a call submitted as a different method", async () => {
    const client = flowClient([]);
    const prepared: PreparedLifecycleCall = {
      method: "top_up",
      transaction: JSON.stringify({ method: "top_up", pending: [] }),
      source: relayer.publicKey(),
      pendingSigners: [],
      expiresAtLedger: 10,
    };
    await expect(client.submitLifecycleCall(prepared, relayer, "cancel")).rejects.toThrow(/not cancel/);
    await expect(
      client.submitLifecycleCall({ ...prepared, method: "accept" }, relayer),
    ).rejects.toThrow(/is for top_up/);
  });

  it("refuses a submit from anyone but the prepared source", async () => {
    const client = flowClient([]);
    const prepared = await client.prepareLifecycleCall({
      call: { method: "top_up", escrowId: 3n, payer: payer.publicKey(), amount: 10n },
      source: relayer.publicKey(),
    });
    await expect(client.submitLifecycleCall(prepared, payer)).rejects.toThrow(/submitted by its source/);
  });

  it("reports malformed JSON plainly", async () => {
    const client = flowClient([]);
    await expect(
      client.submitLifecycleCall(
        { method: "top_up", transaction: "{", source: relayer.publicKey(), pendingSigners: [], expiresAtLedger: 1 },
        relayer,
      ),
    ).rejects.toThrow(/not valid JSON/);
  });

  it("checks preconditions before simulating", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ status: "Released" }) });
    await expectPrecondition(
      client.prepareLifecycleCall({
        call: { method: "top_up", escrowId: 3n, payer: payer.publicKey(), amount: 10n },
      }),
      "NotFunded",
    );
  });

  it("defaults the source to the call's own signer", async () => {
    const client = makeClient({
      getEscrow: async () => escrow(),
      rpc: { getLatestLedger: async () => ({ sequence: 1 }) },
      contractClientForAddress: () => ({ accept: async () => fakeAssembled("accept", []) }),
    });
    const prepared = await client.prepareLifecycleCall({
      call: { method: "accept", escrowId: 3n, payee: payee.publicKey() },
    });
    expect(prepared.source).toBe(payee.publicKey());
    expect(prepared.pendingSigners).toEqual([]);
  });

  it("prepares a transfer_payee call for the current payee to sign elsewhere", async () => {
    const newPayee = Keypair.random();
    const relayer = Keypair.random();
    const client = makeClient({
      getEscrow: async () => escrow(),
      rpc: { getLatestLedger: async () => ({ sequence: 1000 }) },
      contractClientForAddress: () => ({
        transfer_payee: async () => fakeAssembled("transfer_payee", [payee.publicKey()]),
      }),
    });
    const prepared = await client.prepareLifecycleCall({
      call: { method: "transfer_payee", escrowId: 3n, currentPayee: payee.publicKey(), newPayee: newPayee.publicKey() },
      source: relayer.publicKey(),
    });
    expect(prepared.method).toBe("transfer_payee");
    expect(prepared.source).toBe(relayer.publicKey());
    expect(prepared.pendingSigners).toEqual([payee.publicKey()]);
    expect(JSON.parse(JSON.stringify(prepared))).toEqual(prepared);
  });

  it("rejects a prepared transfer_payee that would fail preconditions", async () => {
    const client = makeClient({ getEscrow: async () => escrow({ status: "Released" }) });
    await expectPrecondition(
      client.prepareLifecycleCall({
        call: {
          method: "transfer_payee",
          escrowId: 3n,
          currentPayee: payee.publicKey(),
          newPayee: payer.publicKey(),
        },
      }),
      "NotFunded",
    );
  });

  it("prepares an extend_refund_after call for the releaser to sign elsewhere", async () => {
    const extend_refund_after = vi.fn(async () => fakeAssembled("extend_refund_after", [releaser.publicKey()]));
    const client = makeClient({
      getEscrow: async () => escrow({ requiresAcceptance: false, refundAfter: 2_000n }),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
      rpc: { getLatestLedger: async () => ({ sequence: 1000 }) },
      contractClientForAddress: () => ({ extend_refund_after }),
    });
    const prepared = await client.prepareLifecycleCall({
      call: {
        method: "extend_refund_after",
        escrowId: 3n,
        payer: payer.publicKey(),
        releaser: releaser.publicKey(),
        newDeadline: 3_000n,
      },
    });
    expect(prepared.method).toBe("extend_refund_after");
    expect(prepared.source).toBe(payer.publicKey());
    expect(prepared.pendingSigners).toEqual([releaser.publicKey()]);
    expect(extend_refund_after).toHaveBeenCalledWith({ escrow_id: 3n, new_deadline: 3_000n });
    expect(JSON.parse(JSON.stringify(prepared))).toEqual(prepared);
  });

  it("rejects a prepared extend_refund_after that would fail preconditions", async () => {
    const client = makeClient({
      getEscrow: async () => escrow({ requiresAcceptance: false, refundAfter: 2_000n }),
      getLedgerTime: async () => ({ closeTime: 1_000n, sequence: 1, offsetMs: 0 }),
    });
    await expectPrecondition(
      client.prepareLifecycleCall({
        call: {
          method: "extend_refund_after",
          escrowId: 3n,
          payer: payer.publicKey(),
          releaser: releaser.publicKey(),
          newDeadline: 1_500n,
        },
      }),
      "InvalidRefundExtension",
    );
  });
});

describe("createEscrow with requiresAcceptance", () => {
  const base = {
    payer,
    payee: payee.publicKey(),
    token: Keypair.random().publicKey(),
    amount: 10n,
    conditionRef: "ref",
    releaser: releaser.publicKey(),
  };

  it("uses create_escrow_with_acceptance", async () => {
    const unwrap = vi.fn(() => 12n);
    const create_escrow_with_acceptance = vi.fn(async () => ({
      isReadCall: false,
      sign: async () => {},
      send: async () => ({ result: { unwrap }, sendTransactionResponse: { hash: "h" } }),
    }));
    const client = makeClient({ contractClient: () => ({ create_escrow_with_acceptance }) });

    const result = await client.createEscrow({ ...base, requiresAcceptance: true });

    expect(result.escrowId).toBe(12n);
    expect(create_escrow_with_acceptance).toHaveBeenCalledWith(
      expect.objectContaining({ requires_acceptance: true, payer: payer.publicKey(), releaser: releaser.publicKey() }),
    );
  });

  it("rejects combinations the contract has no entry point for", async () => {
    const client = makeClient({ contractClient: () => ({}) });
    await expect(client.createEscrow({ ...base, requiresAcceptance: true, notifyPayee: true })).rejects.toThrow(
      /cannot be combined/,
    );
    await expect(
      client.createEscrow({ ...base, requiresAcceptance: true, releaseNotBefore: 5n }),
    ).rejects.toThrow(/cannot be combined/);
  });

  it("rejects fees before calling the acceptance-only entry point", async () => {
    const client = makeClient({ contractClient: () => ({}) });
    await expect(
      client.createEscrow({
        ...base,
        requiresAcceptance: true,
        feeRecipient: Keypair.random().publicKey(),
        feeBps: 100,
      }),
    ).rejects.toThrow(/cannot be combined/);
  });
});

describe("waitForStatus", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A client whose `getStatus` returns `statuses` in order, then repeats the last one. */
  function statusSequence(...statuses: EscrowStatus[]) {
    const getStatus = vi.fn();
    for (const status of statuses) getStatus.mockResolvedValueOnce(status);
    getStatus.mockResolvedValue(statuses[statuses.length - 1]);
    return { client: makeClient({ getStatus }), getStatus };
  }

  it("resolves once a target status is observed", async () => {
    const { client, getStatus } = statusSequence("Funded", "Funded", "Released");
    const asserted = expect(
      client.waitForStatus(7n, ["Released"], { timeoutMs: 10_000, pollIntervalMs: 1_000 }),
    ).resolves.toEqual({ escrowId: 7n, status: "Released" });

    await vi.advanceTimersByTimeAsync(2_000);
    await asserted;
    expect(getStatus).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves immediately when the escrow is already at a target status", async () => {
    const { client, getStatus } = statusSequence("Refunded");
    await expect(client.waitForStatus(1n, ["Refunded"], { timeoutMs: 5_000 })).resolves.toEqual({
      escrowId: 1n,
      status: "Refunded",
    });
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps polling while the status is non-terminal", async () => {
    const { client, getStatus } = statusSequence("Funded", "Funded", "Funded");
    const wait = client.waitForStatus(2n, ["Released"], { timeoutMs: 2_500, pollIntervalMs: 1_000 });
    const error = wait.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(2_500);
    const rejected = await error;
    expect(rejected).toBeInstanceOf(WaitTimeoutError);
    expect(getStatus).toHaveBeenCalledTimes(3);
  });

  it("rejects with WaitTimeoutError carrying the last status when the deadline passes", async () => {
    const { client } = statusSequence("Funded");
    const wait = client.waitForStatus(5n, ["Released"], { timeoutMs: 2_500, pollIntervalMs: 1_000 });
    const error = wait.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(2_500);
    const rejected = await error;
    expect(rejected).toBeInstanceOf(WaitTimeoutError);
    expect((rejected as WaitTimeoutError).lastStatus).toBe("Funded");
    expect((rejected as WaitTimeoutError).targetStatuses).toEqual(["Released"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("times out even while a status read is still in flight", async () => {
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce("Funded")
      .mockImplementationOnce(() => new Promise<EscrowStatus>(() => {}));
    const client = makeClient({ getStatus });
    const wait = client.waitForStatus(3n, ["Released"], { timeoutMs: 2_000, pollIntervalMs: 100 });
    const error = wait.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(2_000);
    const rejected = await error;
    expect(rejected).toBeInstanceOf(WaitTimeoutError);
    expect((rejected as WaitTimeoutError).lastStatus).toBe("Funded");
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["Released", "Refunded", "Cancelled"] as const)(
    "short-circuits when the escrow settles as %s outside the target set",
    async (status) => {
      const { client, getStatus } = statusSequence(status);
      const wait = client.waitForStatus(4n, ["Funded"], { timeoutMs: 30_000, pollIntervalMs: 1_000 });
      const error = wait.catch((e: unknown) => e);

      await vi.advanceTimersByTimeAsync(1);
      const rejected = await error;
      expect(rejected).toBeInstanceOf(WaitTimeoutError);
      expect((rejected as WaitTimeoutError).lastStatus).toBe(status);
      expect(getStatus).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("rejects immediately for an unknown escrow id with getStatus's error", async () => {
    const notFound = new NotFoundError("no such escrow");
    const client = makeClient({
      getStatus: vi.fn(async () => {
        throw notFound;
      }),
    });

    await expect(client.waitForStatus(99n, ["Released"], { timeoutMs: 5_000 })).rejects.toBe(notFound);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects an already-aborted signal without reading the escrow", async () => {
    const { client, getStatus } = statusSequence("Funded");
    const controller = new AbortController();
    controller.abort();

    const rejected = await client.waitForStatus(1n, ["Released"], {
      timeoutMs: 5_000,
      signal: controller.signal,
    }).catch((e: unknown) => e);

    expect(rejected).toBeInstanceOf(DOMException);
    expect((rejected as DOMException).name).toBe("AbortError");
    expect(getStatus).not.toHaveBeenCalled();
  });

  it("rejects with the signal's reason when aborted mid-wait and clears its timers", async () => {
    const { client, getStatus } = statusSequence("Funded");
    const controller = new AbortController();
    const wait = client.waitForStatus(1n, ["Released"], {
      timeoutMs: 10_000,
      pollIntervalMs: 1_000,
      signal: controller.signal,
    });
    const error = wait.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(1);
    expect(getStatus).toHaveBeenCalledTimes(1);
    controller.abort();

    const rejected = await error;
    expect(rejected).toBeInstanceOf(DOMException);
    expect((rejected as DOMException).name).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);

    // No further reads after the abort.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getStatus).toHaveBeenCalledTimes(1);
  });

  it("does not start another poll when the deadline and a read race", async () => {
    const getStatus = vi.fn().mockImplementation(
      () => new Promise<EscrowStatus>((resolve) => setTimeout(() => resolve("Funded"), 500)),
    );
    const client = makeClient({ getStatus });
    const wait = client.waitForStatus(1n, ["Released"], { timeoutMs: 700, pollIntervalMs: 100 });
    const error = wait.catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(error).resolves.toBeInstanceOf(WaitTimeoutError);
    // The second read was in flight when the deadline fired; let it finish too.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("validates its arguments before any network call", async () => {
    const { client, getStatus } = statusSequence("Funded");
    await expect(client.waitForStatus(1n, [], { timeoutMs: 1_000 })).rejects.toThrow(RangeError);
    await expect(client.waitForStatus(1n, ["Released"], { timeoutMs: 0 })).rejects.toThrow(RangeError);
    await expect(
      client.waitForStatus(1n, ["Released"], { timeoutMs: 1_000, pollIntervalMs: 0 }),
    ).rejects.toThrow(RangeError);
    expect(getStatus).not.toHaveBeenCalled();
  });
});
