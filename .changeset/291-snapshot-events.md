---
"@docforum/escrow-sdk": minor
---

Lower the mirrored batch limits to match the contract after issue #291 grew the lifecycle event payload: `MAX_BATCH_SIZE` `16 → 9` and `MAX_SETTLE_OPS` `12 → 9` (see docs/adr/0016). `createEscrows` and `settleMany` still chunk larger inputs automatically, so callers that go through the SDK keep working — they just issue more transactions.
