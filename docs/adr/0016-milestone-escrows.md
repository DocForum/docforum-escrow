# ADR 0016: Contract-level milestone escrows

**Status:** accepted for contract-level milestones (issue #21)

## Context

Real agreements often pay in stages — for example a deposit on start, an
intermediate delivery, and a final payout on completion. Today the TypeScript
SDK provides a client-side milestone grouping (`createMilestoneEscrow`,
`releaseMilestone`, `refundMilestone`, `getMilestones` in `sdk/src/milestones.ts`)
that creates one ordinary single-tranche escrow per tranche and links them
only by tagging `condition_ref` as `<base>#m<i+1>/<n>`.

While the SDK grouping works on the deployed single-tranche contract, it has
three structural limitations:

1. **Multiple escrow IDs:** N tranches produce N independent on-chain escrows
   with no on-chain parent record; indexers and payees have to reconstruct the
   group from `condition_ref` string tags, which also consume bytes of the
   64-byte `condition_ref` budget.
2. **Multiple deposit transactions:** Funding N tranches requires N separate
   transactions. A failure partway through leaves the payer with partially
   funded escrows (`MilestoneEscrowPartialError`) that must be manually
   released or refunded.
3. **No atomic schedule:** Neither the payer nor the payee can verify in one
   atomic deposit that all stages of the agreement were funded together.

Contract-level milestone support solves all three: one escrow ID, one deposit
transaction, and one atomic, auditable schedule on-chain.

## Decision

### 1. Fixed schedule at creation (not free-form partial releases)

Keep the existing `create_escrow` entry point and single-tranche behavior
completely unchanged. Add:

- `create_milestone_escrow(payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps, milestones: Vec<i128>) -> Result<u64, Error>`
- `release_milestone(escrow_id: u64, index: u32, caller: Address) -> Result<(), Error>`
- `get_milestones(escrow_id: u64) -> Result<Vec<MilestoneTranche>, Error>`

We choose a **fixed list of tranche amounts declared at creation** rather than
free-form partial releases (`release_partial(id, amount)`):

- Payer and payee can inspect the exact agreed stages on-chain via
  `get_milestones(escrow_id)` before relying on the escrow (threat model T8).
- Validation happens before any auth prompt or token transfer: the schedule
  must be non-empty, have at most `MAX_MILESTONES` (16) tranches, every
  tranche must be strictly positive, and the checked sum of all tranches must
  equal `amount` (`Error::InvalidMilestoneSchedule`).
- One-shot custom splits are already served by `settle(escrow_id, caller, payee_amount)`.
- Because the schedule total is fixed at creation, `top_up` rejects milestone
  escrows (`Error::MilestoneTopUpUnsupported`) and `settle` rejects them
  (`Error::SettlementNotSupported`).

The schedule is stored in an appended persistent storage key
`DataKey::Milestones(escrow_id)` holding `Vec<MilestoneTranche>` (`amount: i128`,
`released: bool`), so `EscrowData` and `StoredEscrow` keep their existing
layout unchanged.

### 2. Out-of-order milestone releases are allowed

`release_milestone(escrow_id, index, caller)` releases tranche `index`
(0-based) regardless of whether earlier indices have been released:

- Real agreements often have independent deliverables where stage 2 finishes
  before stage 1. Per ADR 0001 and ADR 0002, the contract enforces **who**
  may release (the stored releaser), never **why** or in what business order.
- In-order release (`0, 1, 2, ...`) works naturally as a subset.
- Each tranche's `released` boolean is checked and flipped to `true` before
  any token transfer (checks-effects-interactions, threat model T4). Attempting
  to release the same tranche twice fails with `Error::MilestoneAlreadyReleased`.

### 3. Status model and refunds on partially released escrows

Add a non-terminal status variant `EscrowStatus::PartiallyReleased`:

- Creation sets `EscrowStatus::Funded`.
- Releasing a tranche when at least one other tranche remains unreleased
  subtracts `tranche.amount` from `data.amount` and per-token `Liability`,
  transitions status to `EscrowStatus::PartiallyReleased`, refreshes TTLs,
  and emits `MilestoneReleased { escrow_id, index, amount, remaining }`.
- Releasing the **last** unreleased tranche sets `data.amount = 0`,
  subtracts `tranche.amount` from `Liability`, transitions to terminal
  `EscrowStatus::Released`, reclaims `DataKey::Escrow(escrow_id)` per
  ADR 0013 (while keeping `DataKey::Status` and `DataKey::Milestones` readable
  for the post-settlement audit window), and emits both `MilestoneReleased`
  and the terminal `("ESCROW", "released", escrow_id)` lifecycle event.
- A single-tranche milestone escrow (`milestones = [amount]`) transitions
  directly from `Funded` to `Released` on `release_milestone(id, 0, caller)`.
- `refund` (by the releaser, by the payee voluntarily, or by anyone after
  `refund_after`), `refund_with_approvals`, and `settle_many(..., Refund)`
  accept both `Funded` and `PartiallyReleased` escrows. Because `data.amount`
  tracks the exact unreleased remainder, refund returns **only the unreleased
  remainder** to `refund_to`, reduces `Liability` by that remainder, sets
  status to terminal `EscrowStatus::Refunded`, and reclaims `DataKey::Escrow`.
  `refund_after` therefore applies strictly to the unreleased remainder.
- `release` on a `Funded` or `PartiallyReleased` milestone escrow settles all
  remaining unreleased tranches in one call (marking them `released = true`)
  and transitions to `Released`, matching streamed vesting's early-close
  semantics (ADR 0012).
- `cancel` remains restricted to `Funded` only and never acts on a
  `PartiallyReleased` escrow.
- If a protocol fee (`fee_recipient`/`fee_bps`, ADR 0010) is configured, the
  fee is taken off the top of each released tranche
  (`floor(tranche.amount * fee_bps / 10_000)`) and never on `refund`.
- Like `release` and `refund`, `release_milestone` is an outbound path and is
  never gated by the emergency pause (invariant I8, ADR 0011).

### 4. Generalized Invariant I3

Across every interleaving of `release_milestone`, `release`, and `refund`:

- Each tranche pays out at most once (`released: false -> true`, never reset).
- `data.amount` always equals the sum of unreleased tranche amounts.
- The sum paid to `payee` + `fee_recipient` + `refund_to` never exceeds the
  original `amount` (and equals it once terminal).
- Per-token `Liability` is decremented by the exact gross amount leaving the
  escrow on every tranche release and on final refund.

### 5. Non-breaking TypeScript SDK migration path

The TypeScript SDK (`@docforum/escrow-sdk`) must not break existing callers
of `createMilestoneEscrow`, `releaseMilestone`, `refundMilestone`, and
`getMilestones` (hard rule 3 — strict semver):

1. **Phase 1 (this PR):** Contract entry points land and generated bindings
   (`sdk/src/generated/contract-client.ts`) and `EscrowStatus`
   (`"PartiallyReleased"`) are updated. Existing SDK milestone grouping
   helpers continue to work unchanged against both the live single-tranche
   testnet deployment and the updated contract.
2. **Phase 2 (opt-in on-chain mode, minor SDK release):** Mirroring
   `BatchOptions.mode: "onchain"` (issue #328), `CreateMilestoneEscrowParams`
   can accept an optional `mode?: "grouped" | "onchain"` (defaulting to
   `"grouped"`). In `"onchain"` mode, `createMilestoneEscrow` calls
   `create_milestone_escrow` in a single transaction and returns a handle
   tagged with `mode: "onchain"` and the single `escrowId`. `releaseMilestone`,
   `refundMilestone`, and `getMilestones` inspect the handle and dispatch to
   `release_milestone`, `refund`, and `get_milestones` respectively (mapping
   unreleased tranches of a `Refunded` escrow to `"refunded"`).
3. **Phase 3 (future major SDK release):** Once the milestone-capable contract
   is deployed on testnet and mainnet and integrators have migrated, `"onchain"`
   can become the default mode and `"grouped"` can be deprecated.

## Consequences

- Integrators gain single-transaction, single-ID, atomic milestone schedules
  with partial releases and remainder-only refunds.
- `EscrowStatus` gains a fifth variant (`PartiallyReleased`), which is
  non-terminal; indexers and SDK code that switch exhaustively on
  `EscrowStatus` must handle it.
- Existing `create_escrow`, `release`, `refund`, and `EscrowData` storage
  layouts remain backwards-compatible.
- `MAX_MILESTONES` (16) bounds per-escrow storage and iteration cost.
