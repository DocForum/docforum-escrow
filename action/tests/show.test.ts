import { describe, expect, it, vi } from "vitest";
import { NotFoundError, type Escrow } from "../../sdk/src/index.js";
import { readEscrowForShow, type ShowClient } from "../src/show.js";

const escrow = { status: "Funded", amount: 5n } as Escrow;

describe("readEscrowForShow", () => {
  it("returns the record and its status", async () => {
    const client: ShowClient = { getEscrow: vi.fn().mockResolvedValue(escrow), getStatus: vi.fn() };
    await expect(readEscrowForShow(client, 7n)).resolves.toEqual({ escrow, status: "Funded" });
    expect(client.getStatus).not.toHaveBeenCalled();
  });

  it("falls back to getStatus when the settled record was reclaimed", async () => {
    const client: ShowClient = {
      getEscrow: vi.fn().mockRejectedValue(new NotFoundError("reclaimed")),
      getStatus: vi.fn().mockResolvedValue("Released"),
    };
    await expect(readEscrowForShow(client, 7n)).resolves.toEqual({ escrow: null, status: "Released" });
    expect(client.getStatus).toHaveBeenCalledWith(7n);
  });

  it("fails when the id never existed (getStatus is not found too)", async () => {
    const client: ShowClient = {
      getEscrow: vi.fn().mockRejectedValue(new NotFoundError("missing")),
      getStatus: vi.fn().mockRejectedValue(new NotFoundError("missing")),
    };
    await expect(readEscrowForShow(client, 7n)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("does not swallow other errors", async () => {
    const boom = new Error("rpc down");
    const client: ShowClient = { getEscrow: vi.fn().mockRejectedValue(boom), getStatus: vi.fn() };
    await expect(readEscrowForShow(client, 7n)).rejects.toBe(boom);
    expect(client.getStatus).not.toHaveBeenCalled();
  });
});
