/** One escrow record as returned by the indexer (all numeric fields are strings, as GraphQL serializes them). */
export interface IndexedEscrow {
  id: string;
  escrowId: string;
  payer: string;
  payee: string;
  token: string;
  amount: string;
  conditionRef: string;
  releasers: string[];
  threshold: string;
  refundAfter: string | null;
  notifyPayee: boolean;
  requiresAcceptance: boolean;
  acceptedAt: string | null;
  status: "Funded" | "Released" | "Refunded";
  updatedLedger: string;
}

/** One page of {@link IndexedEscrow} records plus the cursor to fetch the next page. */
export interface EscrowPage {
  nodes: IndexedEscrow[];
  endCursor: string | null;
  hasNextPage: boolean;
}

/** One state transition of an escrow, from the indexer's `EscrowEvent` entity (numeric fields are strings, as GraphQL serializes them). */
export interface IndexedEscrowEvent {
  /** The contract action that caused the transition, e.g. `created` or `released`. */
  action: string;
  /** Hash of the transaction that emitted the event. */
  transactionHash: string;
  /** Ledger the event was emitted in. */
  ledger: string;
}

/** One page of {@link IndexedEscrowEvent} records, oldest ledger first, plus the cursor to fetch the next page. */
export interface EscrowEventPage {
  nodes: IndexedEscrowEvent[];
  endCursor: string | null;
  hasNextPage: boolean;
}

/** Configuration for an {@link EscrowIndexerClient}. */
export interface EscrowIndexerClientConfig {
  /** URL for an indexer deployed by the application operator. */
  endpoint: string;
  /** Injectable fetch implementation for tests and custom runtimes. */
  fetch?: typeof fetch;
}

const QUERY = `query ListEscrows($first: Int!, $after: Cursor, $filter: EscrowFilter) {
  escrows(first: $first, after: $after, filter: $filter) {
    nodes { id escrowId payer payee token amount conditionRef releasers threshold refundAfter notifyPayee requiresAcceptance acceptedAt status updatedLedger }
    pageInfo { endCursor hasNextPage }
  }
}`;

// Ordered by ledger, with the row id as a tie-breaker so two events in one
// ledger always page in the same order.
const EVENTS_QUERY = `query ListEscrowEvents($first: Int!, $after: Cursor, $filter: EscrowEventFilter) {
  escrowEvents(first: $first, after: $after, filter: $filter, orderBy: [LEDGER_ASC, ID_ASC]) {
    nodes { action transactionHash ledger }
    pageInfo { endCursor hasNextPage }
  }
}`;

/** Typed read-only client for a consumer-operated SubQuery endpoint. */
export class EscrowIndexerClient {
  private readonly endpoint: URL;
  private readonly fetcher: typeof fetch;

  constructor(config: EscrowIndexerClientConfig) {
    this.endpoint = new URL(config.endpoint);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(this.endpoint.hostname);
    if (this.endpoint.protocol !== "https:" && !(this.endpoint.protocol === "http:" && local)) {
      throw new Error("Indexer endpoints must use HTTPS (HTTP is allowed only on localhost).");
    }
    this.fetcher = config.fetch ?? fetch;
  }

  /**
   * Fetches one page of indexed escrows (`first` between 1 and 100, default 50;
   * `after` is a cursor from a prior page).
   *
   * Filters restrict the page by an indexed `Escrow` field and **combine with
   * AND**: `{ status: "Funded", token }` returns only funded escrows in that
   * token. `payer`, `payee` and `token` match one address exactly. `status` is
   * one status or a non-empty list (a list matches any of them, so
   * `["Released", "Refunded"]` means "settled"). Omit a filter to leave that
   * field unrestricted.
   */
  async listEscrows(options: {
    first?: number;
    after?: string | null;
    payer?: string;
    payee?: string;
    status?: IndexedEscrow["status"] | readonly IndexedEscrow["status"][];
    token?: string;
  } = {}): Promise<EscrowPage> {
    const first = options.first ?? 50;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new RangeError("first must be an integer between 1 and 100");
    }

    const filter: Record<string, { equalTo: string } | { in: string[] }> = {};
    if (options.payer) filter.payer = { equalTo: options.payer };
    if (options.payee) filter.payee = { equalTo: options.payee };
    if (options.status !== undefined) {
      if (typeof options.status === "string") {
        filter.status = { equalTo: options.status };
      } else {
        const statuses = [...new Set(options.status)];
        if (statuses.length === 0) throw new RangeError("status must be one status or a non-empty list");
        filter.status = statuses.length === 1 ? { equalTo: statuses[0] as string } : { in: statuses };
      }
    }
    if (options.token) filter.token = { equalTo: options.token };

    let response: Response;
    try {
      response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: QUERY,
          variables: { first, after: options.after ?? null, filter: Object.keys(filter).length ? filter : null },
        }),
      });
      if (!response.ok) throw new Error("request failed");
      const payload: unknown = await response.json();
      return parseEscrowPage(payload);
    } catch {
      throw new Error("The escrow indexer query failed.");
    }
  }

  /**
   * Fetches one page of an escrow's event history from the indexer's
   * `EscrowEvent` entity, oldest ledger first (`first` between 1 and 100,
   * default 50; `after` is a cursor from a prior page). Each node is
   * `{ action, transactionHash, ledger }`. An unknown escrow id returns an
   * empty page, not an error.
   */
  async listEscrowEvents(
    escrowId: bigint | number | string,
    options: { first?: number; after?: string | null } = {},
  ): Promise<EscrowEventPage> {
    const first = options.first ?? 50;
    if (!Number.isInteger(first) || first < 1 || first > 100) {
      throw new RangeError("first must be an integer between 1 and 100");
    }
    const id = String(escrowId);
    if (!/^\d+$/.test(id)) throw new RangeError("escrowId must be a non-negative integer");

    try {
      const response = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: EVENTS_QUERY,
          variables: { first, after: options.after ?? null, filter: { escrowId: { equalTo: id } } },
        }),
      });
      if (!response.ok) throw new Error("request failed");
      const payload: unknown = await response.json();
      return parseEventPage(payload);
    } catch {
      throw new Error("The escrow indexer query failed.");
    }
  }
}

function parseEscrowPage(payload: unknown): EscrowPage {
  if (!payload || typeof payload !== "object") throw new Error("invalid indexer response");
  const data = (payload as { data?: { escrows?: unknown }; errors?: unknown }).data?.escrows;
  if (!data || typeof data !== "object") throw new Error("missing escrow page");
  const page = data as { nodes?: unknown; pageInfo?: { endCursor?: unknown; hasNextPage?: unknown } };
  if (!Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") {
    throw new Error("invalid escrow page");
  }
  return {
    nodes: page.nodes as IndexedEscrow[],
    endCursor: typeof page.pageInfo.endCursor === "string" ? page.pageInfo.endCursor : null,
    hasNextPage: page.pageInfo.hasNextPage,
  };
}

function parseEventPage(payload: unknown): EscrowEventPage {
  if (!payload || typeof payload !== "object") throw new Error("invalid indexer response");
  const data = (payload as { data?: { escrowEvents?: unknown } }).data?.escrowEvents;
  if (!data || typeof data !== "object") throw new Error("missing escrow event page");
  const page = data as { nodes?: unknown; pageInfo?: { endCursor?: unknown; hasNextPage?: unknown } };
  if (!Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") {
    throw new Error("invalid escrow event page");
  }
  return {
    nodes: page.nodes.map((node) => {
      const n = node as { action?: unknown; transactionHash?: unknown; ledger?: unknown };
      if (typeof n.action !== "string" || typeof n.transactionHash !== "string" || typeof n.ledger !== "string") {
        throw new Error("invalid escrow event");
      }
      return { action: n.action, transactionHash: n.transactionHash, ledger: n.ledger };
    }),
    endCursor: typeof page.pageInfo.endCursor === "string" ? page.pageInfo.endCursor : null,
    hasNextPage: page.pageInfo.hasNextPage,
  };
}
