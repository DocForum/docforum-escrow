import type { EscrowClient, EscrowEvent } from "../../../sdk/src/index.js";

/** `unavailable` keeps a failed lookup apart from an escrow with no events. */
export type History =
  | { state: "loaded"; events: EscrowEvent[]; complete: boolean }
  | { state: "unavailable" };

// One page covers a limited ledger window, so a quiet contract still needs
// several. The cap only stops a very busy contract from loading forever.
const MAX_PAGES = 100;
// The oldest retained ledger moves forward while the page is loading.
const RETENTION_MARGIN = 20;

interface LedgerRange {
  oldestLedger: number;
  latestLedger: number;
}

async function retainedLedgers(rpcUrl: string): Promise<LedgerRange> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
  });
  if (!response.ok) throw new Error(`getHealth returned HTTP ${response.status}`);
  const { result } = (await response.json()) as { result?: Partial<LedgerRange> };
  if (!Number.isSafeInteger(result?.oldestLedger) || !Number.isSafeInteger(result?.latestLedger)) {
    throw new Error("getHealth did not report the retained ledger range");
  }
  return result as LedgerRange;
}

/** Event cursors start with a 64-bit id whose high 32 bits are the ledger. */
function cursorLedger(cursor: string): number {
  return Number(BigInt(cursor.split("-")[0]) >> 32n);
}

/** Reads every event the RPC still retains for one escrow. */
export async function loadHistory(
  client: Pick<EscrowClient, "getEvents">,
  rpcUrl: string,
  escrowId: bigint,
): Promise<History> {
  try {
    const { oldestLedger, latestLedger } = await retainedLedgers(rpcUrl);
    const events: EscrowEvent[] = [];
    let page = await client.getEvents({
      fromLedger: Math.max(1, Math.min(oldestLedger + RETENTION_MARGIN, latestLedger)),
      escrowId,
    });
    events.push(...page.events);
    for (let pages = 1; ; pages += 1) {
      const cursor = page.nextCursor;
      if (!cursor || cursorLedger(cursor) >= latestLedger) return { state: "loaded", events, complete: true };
      if (pages >= MAX_PAGES) return { state: "loaded", events, complete: false };
      page = await client.getEvents({ cursor, escrowId });
      events.push(...page.events);
      if (page.nextCursor === cursor) return { state: "loaded", events, complete: true };
    }
  } catch {
    return { state: "unavailable" };
  }
}
