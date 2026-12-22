/**
 * Offline unit tests for the SDK's pooled escrow surface (issue #113,
 * docs/adr/0011). The validation cases must reject *before* any RPC call;
 * the release-deadline and closeFailedRound cases (issue #470) replace the
 * contract client with fakes. The suite makes no network requests and is
 * safe for CI.
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ContractError,
  EscrowClient,
  MAX_CONDITION_REF_LENGTH,
  pooledPhase,
  type CreatePooledQuorumEscrowParams,
} from "../src/index.js";
import { utf8ByteLength } from "../src/internal.js";
import { encodeArgs, expectMatchesSpec, makeClient, readResult, sendableTx } from "./contract-spec-args.js";

const client = new EscrowClient({
  // Never contacted: validation fails before the client is built.
  contractId: Keypair.random().publicKey(),
  rpcUrl: "https://127.0.0.1:1",
});

const creator = Keypair.random();

function pooledCreateParams(overrides: Record<string, unknown>) {
  return {
    creator,
    payee: Keypair.random().publicKey(),
    token: Keypair.random().publicKey(),
    fundingTarget: 1_000_000n,
    conditionRef: "pooled-validation",
    releaser: Keypair.random().publicKey(),
    fundingDeadline: 1_760_000_000n,
    ...overrides,
  } as never;
}

describe("createPooledEscrow validation", () => {
  it("rejects an oversized conditionRef", async () => {
    await expect(
      client.createPooledEscrow(pooledCreateParams({ conditionRef: "a".repeat(MAX_CONDITION_REF_LENGTH + 1) }))
    ).rejects.toThrow(/conditionRef/);
  });

  it("rejects a conditionRef over the byte limit even when its char count fits", async () => {
    // 33 two-byte characters = 66 bytes (> 64) but only 33 UTF-16 units.
    await expect(
      client.createPooledEscrow(pooledCreateParams({ conditionRef: "é".repeat(33) }))
    ).rejects.toThrow(/conditionRef/);
  });

  it("rejects a non-positive funding target", async () => {
    for (const fundingTarget of [0n, -1n]) {
      await expect(
        client.createPooledEscrow(pooledCreateParams({ fundingTarget }))
      ).rejects.toThrow(/fundingTarget/);
    }
  });

  it("rejects a non-positive funding deadline", async () => {
    await expect(
      client.createPooledEscrow(pooledCreateParams({ fundingDeadline: 0n }))
    ).rejects.toThrow(/fundingDeadline/);
  });

  it("passes validation for a well-formed request, then needs the network", async () => {
    // Valid input only fails on the (unreachable) RPC connection — i.e. no
    // validation error fired.
    await expect(client.createPooledEscrow(pooledCreateParams({}))).rejects.not.toThrow(
      /conditionRef must|fundingTarget must|fundingDeadline must/
    );
  });
});

describe("utf8ByteLength boundary", () => {
  it("counts astral (emoji) characters as 4 bytes", () => {
    expect(utf8ByteLength("😀")).toBe(4);
    expect(utf8ByteLength("😀".repeat(16))).toBe(64);
  });

  it("accepts exactly 64 bytes and rejects 65 for multi-byte input", async () => {
    // 32 two-byte characters = 64 bytes: the length check must pass.
    // The call then fails on the unreachable network, not on conditionRef.
    await expect(
      client.createPooledEscrow(pooledCreateParams({ conditionRef: "é".repeat(32) }))
    ).rejects.not.toThrow(/conditionRef/);
    // 16 emoji = 64 bytes: must pass the length check.
    await expect(
      client.createPooledEscrow(pooledCreateParams({ conditionRef: "😀".repeat(16) }))
    ).rejects.not.toThrow(/conditionRef/);
    // 16 emoji + 1 ASCII = 65 bytes: must fail.
    await expect(
      client.createPooledEscrow(pooledCreateParams({ conditionRef: "😀".repeat(16) + "a" }))
    ).rejects.toThrow(/conditionRef/);
  });
});

describe("contribute validation", () => {
  it("rejects zero and negative contribution amounts", async () => {
    for (const amount of [0n, -5n]) {
      await expect(
        client.contribute({ escrowId: 7n, payer: creator, amount })
      ).rejects.toThrow(/amount must be/);
    }
  });
});

describe("createPooledQuorumEscrow", () => {
  const closeTime = 1_900_000_000n;
  const releasers = [Keypair.random().publicKey(), Keypair.random().publicKey()];

  function quorumParams(overrides: Record<string, unknown> = {}): CreatePooledQuorumEscrowParams {
    return {
      creator,
      payee: Keypair.random().publicKey(),
      token: Keypair.random().publicKey(),
      fundingTarget: 1_000_000n,
      conditionRef: "pooled-quorum-validation",
      releasers,
      threshold: 2,
      fundingDeadline: closeTime + 3_600n,
      ...overrides,
    } as unknown as CreatePooledQuorumEscrowParams;
  }

  function quorumClient(ledgerCloseTime = closeTime) {
    const create_pooled_quorum_escrow = vi.fn(async (_args: Record<string, unknown>) =>
      sendableTx(42n, "pooled-quorum-hash"),
    );
    const contractClient = vi.fn(() => ({ create_pooled_quorum_escrow }));
    const getLedgerTime = vi.fn(async () => ({
      closeTime: ledgerCloseTime,
      sequence: 1,
      offsetMs: 0,
    }));
    const client = makeClient({ contractClient, getLedgerTime });
    return { client, contractClient, create_pooled_quorum_escrow, getLedgerTime };
  }

  it("uses a fresh ledger reading and calls the generated pooled quorum method", async () => {
    const { client, contractClient, create_pooled_quorum_escrow, getLedgerTime } = quorumClient();
    const params = quorumParams();

    await expect(client.createPooledQuorumEscrow(params)).resolves.toEqual({
      escrowId: 42n,
      txHash: "pooled-quorum-hash",
    });
    expect(getLedgerTime).toHaveBeenCalledWith({ maxAgeMs: 0 });
    expect(contractClient).toHaveBeenCalledWith(creator);
    expect(create_pooled_quorum_escrow).toHaveBeenCalledTimes(1);
    const args = create_pooled_quorum_escrow.mock.calls[0][0];
    expectMatchesSpec("create_pooled_quorum_escrow", args);
    expect(args).toEqual({
      creator: creator.publicKey(),
      payee: params.payee,
      token: params.token,
      funding_target: params.fundingTarget,
      condition_ref: params.conditionRef,
      releasers,
      threshold: 2,
      funding_deadline: closeTime + 3_600n,
    });
  });

  it("rejects a non-positive target without reading the ledger or invoking the contract", async () => {
    for (const fundingTarget of [0n, -1n]) {
      const { client, create_pooled_quorum_escrow, getLedgerTime } = quorumClient();
      await expect(client.createPooledQuorumEscrow(quorumParams({ fundingTarget })))
        .rejects.toMatchObject({ code: 2 });
      expect(getLedgerTime).not.toHaveBeenCalled();
      expect(create_pooled_quorum_escrow).not.toHaveBeenCalled();
    }
  });

  it("rejects an expired or boundary funding deadline using ledger close time", async () => {
    for (const fundingDeadline of [0n, closeTime - 1n, closeTime]) {
      const { client, create_pooled_quorum_escrow, getLedgerTime } = quorumClient();
      await expect(client.createPooledQuorumEscrow(quorumParams({ fundingDeadline })))
        .rejects.toMatchObject({ code: 34 });
      expect(getLedgerTime).toHaveBeenCalledWith({ maxAgeMs: 0 });
      expect(create_pooled_quorum_escrow).not.toHaveBeenCalled();
    }
  });

  it("rejects an overlong UTF-8 condition reference", async () => {
    const { client, create_pooled_quorum_escrow, getLedgerTime } = quorumClient();
    await expect(
      client.createPooledQuorumEscrow(quorumParams({ conditionRef: "é".repeat(33) })),
    ).rejects.toMatchObject({ code: 7 });
    expect(getLedgerTime).not.toHaveBeenCalled();
    expect(create_pooled_quorum_escrow).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Release deadline (issue #288) and closeFailedRound (issue #289), SDK issue
// #470. Encoding is checked against contract-spec.json with no network.
// ---------------------------------------------------------------------------

describe("createPooledEscrow releaseDeadline", () => {
  const TOKEN = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

  function pooledClient() {
    const create_pooled_escrow = vi.fn(async (_args: Record<string, unknown>) => sendableTx(4n, "pooled-hash"));
    const create_pooled_release_deadline = vi.fn(async (_args: Record<string, unknown>) =>
      sendableTx(5n, "deadline-hash"),
    );
    const invoked: string[] = [];
    const client = makeClient({ contractClient: () => ({ create_pooled_escrow, create_pooled_release_deadline }) });
    const invoke = client["invoke"].bind(client);
    (client as unknown as { invoke: typeof invoke }).invoke = ((method: string, ...rest: unknown[]) => {
      invoked.push(method);
      return (invoke as (...args: unknown[]) => unknown)(method, ...rest);
    }) as typeof invoke;
    return { client, create_pooled_escrow, create_pooled_release_deadline, invoked };
  }

  const base = () => pooledCreateParams({ token: TOKEN, fundingDeadline: 1_900_000_000n });

  it("keeps calling create_pooled_escrow with today's arguments when releaseDeadline is omitted", async () => {
    const { client, create_pooled_escrow, create_pooled_release_deadline, invoked } = pooledClient();

    const result = await client.createPooledEscrow(base());

    expect(result).toEqual({ escrowId: 4n, txHash: "pooled-hash" });
    expect(invoked).toEqual(["create_pooled_escrow"]);
    expect(create_pooled_release_deadline).not.toHaveBeenCalled();
    const args = create_pooled_escrow.mock.calls[0][0];
    expectMatchesSpec("create_pooled_escrow", args);
    expect(Object.keys(args)).not.toContain("release_deadline");
  });

  it("calls create_pooled_release_deadline with the deadline when it is set", async () => {
    const { client, create_pooled_escrow, create_pooled_release_deadline, invoked } = pooledClient();
    const params = { ...(base() as object), releaseDeadline: 1_900_086_400n } as never;

    const result = await client.createPooledEscrow(params);

    expect(result).toEqual({ escrowId: 5n, txHash: "deadline-hash" });
    expect(invoked).toEqual(["create_pooled_release_deadline"]);
    expect(create_pooled_escrow).not.toHaveBeenCalled();
    const args = create_pooled_release_deadline.mock.calls[0][0];
    const encoded = expectMatchesSpec("create_pooled_release_deadline", args);
    expect(args.release_deadline).toBe(1_900_086_400n);
    expect(encoded.at(-1)!.switch().name).toBe("scvU64");
    // Every other argument is exactly what create_pooled_escrow would get.
    const { release_deadline: _deadline, ...rest } = args;
    expect(encodeArgs("create_pooled_escrow", rest).map((v) => v.toXDR("base64"))).toEqual(
      encoded.slice(0, -1).map((v) => v.toXDR("base64")),
    );
  });

  it.each([1_900_000_000n, 1_899_999_999n, 0n])(
    "rejects releaseDeadline %s (not after fundingDeadline) with InvalidReleaseDeadline",
    async (releaseDeadline) => {
      const { client, create_pooled_escrow, create_pooled_release_deadline } = pooledClient();
      await expect(
        client.createPooledEscrow({ ...(base() as object), releaseDeadline } as never),
      ).rejects.toThrow(/InvalidReleaseDeadline/);
      expect(create_pooled_escrow).not.toHaveBeenCalled();
      expect(create_pooled_release_deadline).not.toHaveBeenCalled();
    },
  );
});

describe("getPooled releaseDeadline", () => {
  function pooledRead(tx: unknown) {
    const get_pooled = vi.fn(async (_args: Record<string, unknown>) => tx);
    return { client: makeClient({ contractClient: () => ({ get_pooled }) }), get_pooled };
  }

  it("decodes a release deadline", async () => {
    const { client, get_pooled } = pooledRead(
      readResult({ funding_target: 1_000n, funding_deadline: 1_900_000_000n, release_deadline: 1_900_086_400n }),
    );
    expect(await client.getPooled(3n)).toEqual({
      fundingTarget: 1_000n,
      fundingDeadline: 1_900_000_000n,
      releaseDeadline: 1_900_086_400n,
    });
    expectMatchesSpec("get_pooled", get_pooled.mock.calls[0][0]);
  });

  it("maps a None release deadline to undefined", async () => {
    const { client } = pooledRead(
      readResult({ funding_target: 1_000n, funding_deadline: 1_900_000_000n, release_deadline: null }),
    );
    const pooled = await client.getPooled(3n);
    expect(pooled.releaseDeadline).toBeUndefined();
    expect(pooled.fundingTarget).toBe(1_000n);
  });

  it("decodes a deployment that predates the field by name", async () => {
    const legacy = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("funding_deadline"), val: nativeToScVal(1_900_000_000n, { type: "u64" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("funding_target"), val: nativeToScVal(1_000n, { type: "i128" }) }),
    ]);
    const { client } = pooledRead({
      result: {
        unwrap: () => {
          throw new TypeError("Cannot read properties of undefined");
        },
      },
      simulationData: { result: { retval: legacy } },
    });
    expect(await client.getPooled(3n)).toEqual({
      fundingTarget: 1_000n,
      fundingDeadline: 1_900_000_000n,
      releaseDeadline: undefined,
    });
  });
});

describe("closeFailedRound", () => {
  it("calls close_failed_round with the escrow id, signed by any source", async () => {
    const tx = sendableTx(undefined, "close-hash");
    const close_failed_round = vi.fn(async (_args: Record<string, unknown>) => tx);
    const contractClient = vi.fn((_signer?: unknown) => ({ close_failed_round }));
    const client = makeClient({ contractClient });
    const anyone = Keypair.random();

    const result = await client.closeFailedRound(8n, { source: anyone });

    expect(result).toEqual({ txHash: "close-hash" });
    expect(contractClient).toHaveBeenCalledWith(anyone);
    expect(close_failed_round).toHaveBeenCalledWith({ escrow_id: 8n });
    expectMatchesSpec("close_failed_round", close_failed_round.mock.calls[0][0]);
    expect(tx.unwrap).toHaveBeenCalledTimes(1);
  });

  it.each([
    [30, "RefundNotOpen"],
    [28, "FundingTargetReached"],
    [26, "NotPooled"],
  ])("surfaces contract error %i (%s) with its code", async (code) => {
    const client = makeClient({
      contractClient: () => ({
        close_failed_round: async () => {
          throw new Error(`HostError: Error(Contract, #${code})`);
        },
      }),
    });
    const error = await client.closeFailedRound(8n, { source: Keypair.random() }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ContractError);
    expect((error as ContractError).code).toBe(code);
  });
});

describe("pooledPhase & getPooledPhase (issue #331)", () => {
  const pooled = { fundingTarget: 1_000_000n, fundingDeadline: 1_760_000_000n };

  it("reports open strictly before the deadline when under target", () => {
    expect(
      pooledPhase({ status: "Funded", amount: 400_000n }, pooled, 1_759_999_999n),
    ).toEqual({
      phase: "open",
      remaining: 600_000n,
      deadline: 1_760_000_000n,
    });
  });

  it("reports failed at exactly the deadline when under target (>= boundary)", () => {
    expect(
      pooledPhase({ status: "Funded", amount: 999_999n }, pooled, 1_760_000_000n),
    ).toEqual({
      phase: "failed",
      remaining: 1n,
      deadline: 1_760_000_000n,
    });
  });

  it("reports funded when amount reaches or exceeds target, even at/after deadline", () => {
    expect(
      pooledPhase({ status: "Funded", amount: 1_000_000n }, pooled, 1_760_000_000n),
    ).toEqual({
      phase: "funded",
      remaining: 0n,
      deadline: 1_760_000_000n,
    });
  });

  it("reports phases from a quorum pool's ordinary escrow and pooled fields", () => {
    const quorumEscrow = {
      status: "Funded" as const,
      amount: 0n,
      releasers: ["GONE", "GTWO"],
      threshold: 2,
    };
    expect(pooledPhase(quorumEscrow, pooled, 1_759_999_999n).phase).toBe("open");
    expect(pooledPhase({ ...quorumEscrow, amount: pooled.fundingTarget }, pooled, 1_759_999_999n).phase)
      .toBe("funded");
    expect(pooledPhase({ ...quorumEscrow, status: "Released" as const }, pooled, 1_759_999_999n).phase)
      .toBe("released");
  });

  it("reports released when status is Released", () => {
    expect(
      pooledPhase({ status: "Released", amount: 1_000_000n }, pooled, 1_760_000_500n),
    ).toEqual({
      phase: "released",
      remaining: 0n,
      deadline: 1_760_000_000n,
    });
  });

  it("reports failed when status is Refunded or Cancelled", () => {
    expect(
      pooledPhase({ status: "Refunded", amount: 0n }, pooled, 1_750_000_000n).phase,
    ).toBe("failed");
    expect(
      pooledPhase({ status: "Cancelled", amount: 0n }, pooled, 1_750_000_000n).phase,
    ).toBe("failed");
  });

  it("getPooledPhase combines getEscrow, getPooled, and getLedgerTime", async () => {
    const fakeClient = Object.assign(
      new EscrowClient({
        contractId: Keypair.random().publicKey(),
        rpcUrl: "https://127.0.0.1:1",
      }),
      {
        getEscrow: vi.fn(async () => ({ status: "Funded" as const, amount: 250_000n })),
        getPooled: vi.fn(async () => pooled),
        getLedgerTime: vi.fn(async () => ({ closeTime: 1_759_999_999n, ledgerSequence: 100 })),
      },
    );

    await expect(fakeClient.getPooledPhase(9n)).resolves.toEqual({
      phase: "open",
      remaining: 750_000n,
      deadline: 1_760_000_000n,
    });
  });
});
