// Offline SDK test for `getTokenCaps()` (issue #56). No network: the
// generated contract client is mocked, verifying the mapping from the
// generated binding's simulated result (`max_amount` -> `maxAmount`) and
// that the call is a read-only simulation (never signed or submitted).
import { describe, expect, it, vi } from "vitest";

const { get_token_caps, constructorOptions } = vi.hoisted(() => ({
  get_token_caps: vi.fn(),
  constructorOptions: [] as unknown[],
}));

vi.mock("../src/generated/contract-client.js", () => ({
  Client: class {
    constructor(options: unknown) {
      constructorOptions.push(options);
    }
    get_token_caps = get_token_caps;
  },
}));

import { EscrowClient } from "../src/index.js";

describe("EscrowClient.getTokenCaps (offline, mocked simulation)", () => {
  it("maps the configured caps to camelCase public entries", async () => {
    const configured = [
      {
        token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        max_amount: 1_000_000_000n,
      },
      {
        token: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
        max_amount: 5_000n,
      },
    ];
    get_token_caps.mockResolvedValue({ result: configured });

    const client = new EscrowClient({ contractId: "CCONTRACT" });
    await expect(client.getTokenCaps()).resolves.toEqual([
      {
        token: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        maxAmount: 1_000_000_000n,
      },
      {
        token: "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
        maxAmount: 5_000n,
      },
    ]);
  });

  it("returns an empty array for an uncapped deployment", async () => {
    get_token_caps.mockResolvedValue({ result: [] });

    const client = new EscrowClient({ contractId: "CCONTRACT" });
    await expect(client.getTokenCaps()).resolves.toEqual([]);
  });

  it("is read-only: one simulation, no signing or submission", async () => {
    get_token_caps.mockClear();
    constructorOptions.length = 0;
    get_token_caps.mockResolvedValue({ result: [] });

    const client = new EscrowClient({
      contractId: "CCONTRACT",
      rpcUrl: "http://localhost:8000/soroban/rpc",
      allowHttp: true,
    });
    await client.getTokenCaps();

    expect(get_token_caps).toHaveBeenCalledTimes(1);
    expect(get_token_caps).toHaveBeenCalledWith();

    const options = constructorOptions[0] as Record<string, unknown>;
    expect(options).toMatchObject({
      contractId: "CCONTRACT",
      rpcUrl: "http://localhost:8000/soroban/rpc",
    });
    expect(options.publicKey).toBeUndefined();
    expect(options.signTransaction).toBeUndefined();
  });
});
