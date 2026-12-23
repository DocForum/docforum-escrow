import { NotFoundError, type Escrow, type EscrowClient, type EscrowStatus } from "../../sdk/src/index.js";

/** The slice of {@link EscrowClient} that `show` mode needs. */
export type ShowClient = Pick<EscrowClient, "getEscrow" | "getStatus">;

export interface ShowResult {
  /** The full record, or `null` once the settled escrow's storage was reclaimed. */
  escrow: Escrow | null;
  status: EscrowStatus;
}

/**
 * Reads an escrow for `show` mode. A settled escrow's record can be
 * reclaimed (ADR-0013); the contract keeps its status, so when `getEscrow`
 * reports `NotFound` this falls back to `getStatus`. If the id never existed
 * `getStatus` fails too and that error reaches the caller.
 */
export async function readEscrowForShow(client: ShowClient, escrowId: bigint): Promise<ShowResult> {
  try {
    const escrow = await client.getEscrow(escrowId);
    return { escrow, status: escrow.status };
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    return { escrow: null, status: await client.getStatus(escrowId) };
  }
}
