// Retry only an explicitly confirmed rollback caused by a stale footprint.
// A missing hash, unknown status, unrelated contract rejection, or RPC error
// cannot establish that creation did not occur.
import type { rpc } from "@stellar/stellar-sdk";

const FOOTPRINT_MESSAGE = "trying to access contract data key outside of the footprint";
const MAX_RETRIES = 250;

export function isConfirmedFootprintFailure(result: rpc.Api.GetTransactionResponse): boolean {
  if (result.status !== "FAILED") return false;
  // The confirmed metadata encodes the host diagnostic as an XDR string.
  // The exact byte sequence is invariant across transaction metadata versions.
  const diagnostics = [
    ...(result.diagnosticEventsXdr ?? []).map(event => event.toXDR()),
    result.resultMetaXdr.toXDR(),
  ];
  return diagnostics.some(bytes => bytes.includes(Buffer.from(FOOTPRINT_MESSAGE)));
}

export async function retryFootprintFailure<T>(
  operation: () => Promise<T>,
  confirmedFailure: () => Promise<boolean>,
  onRetry: () => void,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= MAX_RETRIES || !await confirmedFailure()) throw error;
      onRetry();
      // Jitter spreads the next simulations across ledger boundaries rather
      // than synchronizing all competing channels after a failed ledger.
      await wait(250 + Math.random() * 3_000);
    }
  }
}
