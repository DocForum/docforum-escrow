---
file: README.md
section: SDK/contract compatibility
---
`getEvents` and `subscribe` decode `scheduleCreated`, `scheduleFunded` and `scheduleCancelled`. Schedule events carry a `scheduleId` and never match an `escrowId` filter.
