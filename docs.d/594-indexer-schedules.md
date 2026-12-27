---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Indexer recurring schedules (issue #594): a `RecurringSchedule` entity
  from the `schedule` `created`, `funded` and `cancel` events, and a nullable
  `Escrow.scheduleId` linking each period escrow to its schedule. The link
  works whether the period escrow's snapshot or the `funded` event is
  processed first (a `SchedulePeriod` record carries it), and
  `periods_funded` orders `funded` events so an older one never rewinds the
  schedule. Mapping tests cover each event and both same-ledger orders; no
  contract or SDK change.
