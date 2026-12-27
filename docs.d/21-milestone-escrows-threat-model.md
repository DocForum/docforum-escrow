---
file: docs/threat-model.md
section: 3. Threats
---
### T21 — Milestone tranche double-release or remainder over-refund · **High (value loss)**

- **Affected invariants:** I1, I3, I4.
- **Scenario:** On a contract-level milestone escrow (`create_milestone_escrow`,
  issue #21, ADR 0016), an attacker or buggy caller attempts to release the
  same tranche index twice, release an out-of-bounds index, top up a fixed
  milestone schedule, or refund the full original deposit after one or more
  tranches have already been released.
- **Mitigations:**
  - Every tranche carries an immutable `amount` and a one-way `released: bool`
    flag in `DataKey::Milestones(escrow_id)`. `release_milestone` checks
    `!tranche.released` and flips `released = true`, decrements `data.amount`
    and per-token `Liability` by `tranche.amount`, and persists state **before**
    any token transfer or payee callback (checks-effects-interactions, T4).
  - A second release of the same index fails with `MilestoneAlreadyReleased`;
    an out-of-bounds index fails with `InvalidMilestoneIndex`; any release
    after terminal `Released` or `Refunded` fails with `NotFunded`.
  - `refund` (releaser, payee voluntary, or timeout after `refund_after`)
    operates on `EscrowStatus::Funded | EscrowStatus::PartiallyReleased` and
    transfers only `data.amount` (the unreleased remainder) to `refund_to`,
    guaranteeing the generalized I3 invariant: each tranche pays out at most
    once and total payouts never exceed the original `amount`.
  - `top_up` rejects milestone escrows (`MilestoneTopUpUnsupported`) and
    `settle` rejects them (`SettlementNotSupported`), preserving
    `sum(unreleased tranches) == data.amount`.
