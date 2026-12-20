---
file: ARCHITECTURE_ESSENTIALS.md
after: "await client.getEscrow(escrowId);"
---
await client.nextEscrowId();                 // bigint — next id a creation will assign; 0n means no escrows yet, n means ids [0, n) exist (issue #537)
await client.getRecentEscrows(20, { before }); // [{ id, escrow?, status }] newest-first — chunked getEscrows batches, bounded concurrency, getStatus fallback for reclaimed records
