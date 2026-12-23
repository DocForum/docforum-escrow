---
file: ROADMAP.md
section: Phase E7 — Verification, testing & release engineering
---
- [x] Events section covers every published event, checked in CI (issue #605):
  `ARCHITECTURE_ESSENTIALS.md` → Events gains `settled`,
  `RefundDeadlineExtended` and the three `schedule` events, and
  `scripts/check-surface-docs.mjs` now also fails when an event published
  under `contracts/escrow/src/` (an `env.events().publish` topic or a
  `#[contractevent]` struct's snake_case name) has no topic tuple in that
  section or a pending `docs.d/` fragment for it. Docs and tooling only.
