---
"@docforum/escrow-react": minor
---

Issue #559 (Phase E6): added `useSchedule(scheduleId)` (the stored `RecurringSchedule` plus `remainingPeriods`, `nextDueInMs` on the ledger clock, `state` and `isFinished`, polling until the schedule is cancelled or complete) and `useScheduleActions(signer)` with `createSchedule`, `fundNext`, `cancelSchedule` and a separate `approveScheduleAllowance`. `ScheduleTooEarly`, `ScheduleComplete` and `ScheduleCancelled` resolve as a typed `precondition` result. `escrowKeys` gains `schedule` and `schedules`. `EscrowClientLike` now also requires the SDK's schedule methods and `getLedgerTime`, so a hand-written client must provide them (hence the minor bump).
