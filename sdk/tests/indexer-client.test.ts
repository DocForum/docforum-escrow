import { describe, expect, it, vi } from "vitest";
import { EscrowIndexerClient } from "../src/indexer-client.js";

describe("EscrowIndexerClient", () => {
  it("queries a caller-configured endpoint with cursor pagination", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        escrows: {
          nodes: [{ id: "7", escrowId: "7", status: "Funded" }],
          pageInfo: { endCursor: "cursor-1", hasNextPage: true },
        },
      },
    }), { status: 200 }));
    const client = new EscrowIndexerClient({ endpoint: "https://indexer.example.test/graphql", fetch: fetchMock as unknown as typeof fetch });

    await expect(client.listEscrows({ first: 1, after: "cursor-0" })).resolves.toMatchObject({
      nodes: [{ escrowId: "7", status: "Funded" }],
      endCursor: "cursor-1",
      hasNextPage: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://indexer.example.test/graphql"),
      expect.objectContaining({ body: expect.stringContaining('"after":"cursor-0"') }),
    );
  });

  it("filters the page by payer and payee", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        escrows: {
          nodes: [{ id: "8", escrowId: "8", payer: "GPAYER", payee: "GPAYEE", status: "Released" }],
          pageInfo: { endCursor: null, hasNextPage: false },
        },
      },
    }), { status: 200 }));
    const client = new EscrowIndexerClient({ endpoint: "https://indexer.example.test/graphql", fetch: fetchMock as unknown as typeof fetch });

    await expect(client.listEscrows({ payer: "GPAYER", payee: "GPAYEE" })).resolves.toMatchObject({
      nodes: [{ escrowId: "8", status: "Released" }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://indexer.example.test/graphql"),
      expect.objectContaining({
        body: expect.stringContaining('"filter":{"payer":{"equalTo":"GPAYER"},"payee":{"equalTo":"GPAYEE"}}'),
      }),
    );
  });

  it("filters the page by status and token", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      data: {
        escrows: {
          nodes: [{ id: "9", escrowId: "9", status: "Funded", token: "CTOKEN" }],
          pageInfo: { endCursor: null, hasNextPage: false },
        },
      },
    }), { status: 200 }));
    const client = new EscrowIndexerClient({ endpoint: "https://indexer.example.test/graphql", fetch: fetchMock as unknown as typeof fetch });

    await expect(client.listEscrows({ status: "Funded", token: "CTOKEN" })).resolves.toMatchObject({
      nodes: [{ escrowId: "9", status: "Funded", token: "CTOKEN" }],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://indexer.example.test/graphql"),
      expect.objectContaining({
        body: expect.stringContaining('"filter":{"status":{"equalTo":"Funded"},"token":{"equalTo":"CTOKEN"}}'),
      }),
    );
  });

  it("rejects insecure endpoints and invalid page sizes", async () => {
    expect(() => new EscrowIndexerClient({ endpoint: "http://indexer.example.test" })).toThrow("must use HTTPS");
    const client = new EscrowIndexerClient({ endpoint: "http://localhost:3000/graphql" });
    await expect(client.listEscrows({ first: 101 })).rejects.toThrow("between 1 and 100");
  });

  function capture(body: unknown) {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    const client = new EscrowIndexerClient({ endpoint: "https://indexer.example.test/graphql", fetch: fetchMock as unknown as typeof fetch });
    const sent = () => JSON.parse((fetchMock.mock.calls[0] as unknown as [URL, { body: string }])[1].body) as { query: string; variables: Record<string, unknown> };
    return { client, sent };
  }
  const emptyEscrows = { data: { escrows: { nodes: [], pageInfo: { endCursor: null, hasNextPage: false } } } };

  it("maps a status list to an `in` filter and combines every filter with AND", async () => {
    const { client, sent } = capture(emptyEscrows);
    await client.listEscrows({ status: ["Released", "Refunded", "Released"], token: "CUSDC", payer: "GPAYER", first: 10 });
    expect(sent().variables).toEqual({
      first: 10,
      after: null,
      filter: { payer: { equalTo: "GPAYER" }, status: { in: ["Released", "Refunded"] }, token: { equalTo: "CUSDC" } },
    });
  });

  it("maps a one-element status list to equalTo and keeps a single status as equalTo", async () => {
    const one = capture(emptyEscrows);
    await one.client.listEscrows({ status: ["Funded"] });
    expect(one.sent().variables.filter).toEqual({ status: { equalTo: "Funded" } });
    const single = capture(emptyEscrows);
    await single.client.listEscrows({ status: "Funded" });
    expect(single.sent().variables.filter).toEqual({ status: { equalTo: "Funded" } });
  });

  it("rejects an empty status list instead of silently matching everything", async () => {
    const { client } = capture(emptyEscrows);
    await expect(client.listEscrows({ status: [] })).rejects.toThrow(RangeError);
  });

  it("lists an escrow's events ordered by ledger with the exact GraphQL variables", async () => {
    const { client, sent } = capture({
      data: {
        escrowEvents: {
          nodes: [
            { action: "created", transactionHash: "tx-a", ledger: "100" },
            { action: "released", transactionHash: "tx-b", ledger: "120" },
          ],
          pageInfo: { endCursor: "ev-cursor", hasNextPage: true },
        },
      },
    });
    await expect(client.listEscrowEvents(7n, { first: 2, after: "prev" })).resolves.toEqual({
      nodes: [
        { action: "created", transactionHash: "tx-a", ledger: "100" },
        { action: "released", transactionHash: "tx-b", ledger: "120" },
      ],
      endCursor: "ev-cursor",
      hasNextPage: true,
    });
    expect(sent().variables).toEqual({ first: 2, after: "prev", filter: { escrowId: { equalTo: "7" } } });
    expect(sent().query).toContain("escrowEvents(first: $first, after: $after, filter: $filter, orderBy: [LEDGER_ASC, ID_ASC])");
    expect(sent().query).toContain("nodes { action transactionHash ledger }");
  });

  it("defaults the event page size, accepts string and number ids, and returns an empty page for no events", async () => {
    const { client, sent } = capture({ data: { escrowEvents: { nodes: [], pageInfo: { endCursor: null, hasNextPage: false } } } });
    await expect(client.listEscrowEvents("12")).resolves.toEqual({ nodes: [], endCursor: null, hasNextPage: false });
    expect(sent().variables).toEqual({ first: 50, after: null, filter: { escrowId: { equalTo: "12" } } });
    const again = capture({ data: { escrowEvents: { nodes: [], pageInfo: { endCursor: null, hasNextPage: false } } } });
    await again.client.listEscrowEvents(3);
    expect(again.sent().variables.filter).toEqual({ escrowId: { equalTo: "3" } });
  });

  it("validates event-history arguments and rejects malformed responses", async () => {
    const { client } = capture({ data: {} });
    await expect(client.listEscrowEvents(-1n)).rejects.toThrow(RangeError);
    await expect(client.listEscrowEvents("abc")).rejects.toThrow(RangeError);
    await expect(client.listEscrowEvents(1, { first: 0 })).rejects.toThrow(RangeError);
    await expect(client.listEscrowEvents(1, { first: 101 })).rejects.toThrow(RangeError);
    await expect(client.listEscrowEvents(1)).rejects.toThrow("The escrow indexer query failed.");
  });
});
