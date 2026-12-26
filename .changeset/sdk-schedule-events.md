---
"@docforum/escrow-sdk": minor
---

Issue #547 (Phase E6): `getEvents` and `subscribe` now decode the recurring-schedule events into typed `scheduleCreated`, `scheduleFunded` and `scheduleCancelled` variants of `EscrowEvent` (with `scheduleId` and `bigint` amounts and timestamps), and accept them in `types`. Schedule events carry a schedule id, never an escrow id, so an `escrowId` filter never matches them; a malformed one is returned as `unknown` without an `escrowId`.
