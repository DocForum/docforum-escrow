# Escrow state-machine model

This directory contains a finite TLA+ model of the escrow contract's actual behavior in `contracts/escrow/src/lib.rs`. The model is intentionally narrow and follows the implemented escrow rules, not a hypothetical dispute or milestone system that the repo does not contain.

## What it covers

- Funded, Released, Refunded, and Cancelled states
- Single-releaser settlement and M-of-N approval paths
- Optional timeout refunds via `refund_after`
- Payee-initiated voluntary refunds while `Funded` (ADR 0010)
- Earliest-release gating via `release_not_before`
- Payee acceptance gating for `requires_acceptance`
- Payer cancellation before acceptance on acceptance-gated escrows
- Current-payee authorization and payee conservation for `transfer_payee`
- `extend_refund_after`: payer and the single releaser move an active, not-yet-reached deadline strictly later (ADR 0004)
- `rotate_releaser` and `rotate_releaser_with_approvals`: the releaser changes while `Funded`; the quorum variant replaces one member and keeps set size and threshold
- `top_up` by the original payer while `Funded`, tracked in `totalFunded` (created amount plus all top-ups)
- Split settlement via `settle` for single-releaser, single-payee escrows: `payeeAmount` to the payee, the remainder to `refund_to`, under the same release-time and acceptance gates as `release`
- Fund conservation across creation, top-ups and split payouts: paid to payee plus paid to refund plus still held equals created plus top-ups
- Authorization checks for the releaser and timeout cases
- Mutual exclusion of cancel and release eligibility
- Same-ledger race windows where timeout refund and release can both become eligible at the same ledger time, and that exactly one of them settles
- The refund deadline never decreases, and an open timeout refund can never be taken away

## What it intentionally omits

The current contract does not implement a general dispute system, milestone settlement, or arbitration roles. This model therefore does not invent those features. Any future contract change that adds a new lifecycle state or settlement path must update the TLA+ model and re-run TLC.

Fees are out of scope for the model: `settle` amounts here are gross, so the protocol fee the contract takes from the payee share is not represented. The emergency pause is not modelled either, so `TopUp` has no pause guard even though `top_up` is pause-gated in the contract. The modelled escrow is a plain one: pooled and vesting (streamed) escrows, which reject both `top_up` and `settle` in the contract, are not represented.

## Model file and config

- `spec/Escrow.tla` — TLA+ specification
- `spec/Escrow.cfg` — TLC configuration

## TLC installation and run command

The checker used for this repo is TLA+ v1.7.4, downloaded from the official
release and verified against its pinned SHA-256:

```bash
mkdir -p /tmp/tlaplus
curl -fsSL -H 'User-Agent: Mozilla/5.0' \
  -o /tmp/tlaplus/tla2tools.jar \
  https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
echo '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  /tmp/tlaplus/tla2tools.jar' | sha256sum -c -
```

Then run:

```bash
cd /workspaces/docforum-escrow
java -jar /tmp/tlaplus/tla2tools.jar -config spec/Escrow.cfg spec/Escrow.tla
```

CI runs this exact command whenever `spec/**` changes and on its nightly
schedule.

## Verified result

The model checked successfully with TLC (official release v1.7.4, the version CI pins):

- 113802 states generated
- 23334 distinct states found
- 0 states left on queue
- search depth 12, about 2 seconds on one core
- model checking completed without invariants or properties failing

The configuration uses `Actors = {A1, A2, A3, A4}`, `MaxTime = 5`, `MaxAmount = 3`,
and a quorum escrow of `QuorumSet = {A3, A4}` with `QuorumThreshold = 2`. Creation
chooses nondeterministically between a single-releaser and the quorum escrow, and
between no deadline and any deadline strictly in the future, so the quorum and
amendment actions are reachable (they were not before: every escrow was created
single-releaser with no deadline).

## What is checked

Invariants: `TypeOK`, `NoDoubleSettlement`, `FundConservation`, `LedgerMonotonic`,
`TerminalStateConsistency`, `PayoutDestinationSafety`, `CurrentPayeeConservation`,
`ReleaserSetValid`.

Properties (action properties over every step): `MutualExclusion`,
`SameLedgerRace`, `RefundDeadlineMonotonic` (a deadline never decreases or
disappears), `TimeoutStaysEnabled` (once the deadline is reached the timeout
refund stays open until the escrow settles, so `extend_refund_after` cannot
revive a passed deadline), `ReleaserRotationPreservesShape` (rotation swaps one
releaser; set size and threshold are unchanged).

## Contract behavior worth knowing

Written down here rather than changed, because the model follows the contract:

- A releaser can still release after the refund deadline (ADR 0004: the timeout
  adds a refund path, it never removes the releaser's right). So release and
  timeout refund are both enabled once the deadline is reached, and the earlier
  statement of `SameLedgerRace` (`~(ReleaseEnabled /\ TimeoutEnabled)`) was only
  true because the model could not create a deadline. It is now stated as what
  the contract guarantees: when both are enabled, exactly one settles and pays
  only its own destination.
- `rotate_releaser` and `rotate_releaser_with_approvals` compare the new releaser
  with the stored payee (`data.payee`, as `transfer_payee` may have changed it),
  not with the other split recipients in `payeeSet`. A split recipient other than
  the primary payee can be appointed releaser. The model mirrors that.
- `extend_refund_after` has no upper bound on the new deadline and does not
  compare it with `release_not_before`; the model bounds deadlines only by
  `MaxTime`.

## Same-ledger race modeling

The model explores release-vs-timeout races by representing both actions as enabled transitions at the same ledger timestamp when `refund_after` has been reached. This matches the contract rule that releaser settlement still wins if it lands before the timeout refund and that the timeout path becomes available only after the deadline while the escrow remains funded.

## Interpreting counterexamples

If a future model change produces a counterexample, inspect the trace in the order it occurred and compare it to the actual contract conditions in `contracts/escrow/src/lib.rs`. A counterexample usually means one of two things:

1. The model is wrong for the contract, or
2. the contract semantics changed and the spec needs to be updated.

Do not weaken invariants to hide a real contract behavior difference.

## Dependency mapping

| TLA+ action | Contract function | Source file | Notes |
|---|---|---|---|
| `CreateEscrow` | `create_escrow` / `create_escrow_release_time` | `contracts/escrow/src/lib.rs` | Creates a funded escrow with a single releaser and optional `refund_after` / `release_not_before` |
| `ReleaseEscrow` | `release` | `contracts/escrow/src/lib.rs` | Allowed only when the caller is the single releaser and the escrow is still funded |
| `ReleaseWithApprovals` | `release_with_approvals` | `contracts/escrow/src/lib.rs` | Thresholded quorum release using distinct approvers |
| `RefundEscrow` | `refund` | `contracts/escrow/src/lib.rs` | Releaser refund before the timeout; timeout path is modeled separately |
| `TimeoutRefund` | `refund` timeout branch | `contracts/escrow/src/lib.rs` | Anyone may trigger refund once `refund_after` is reached |
| `CancelEscrow` | `cancel` | `contracts/escrow/src/release_refund.rs` | Payer cancellation is limited to funded, unaccepted acceptance escrows |
| `AcceptEscrow` | `accept` | `contracts/escrow/src/lib.rs` | Optional payee authorization for release gating |
| `TransferPayee` | `transfer_payee` | `contracts/escrow/src/payee_transfer.rs` | The current payee of a single-payee escrow may change the stored payee while funded; split escrows reject the call, and the new payee cannot be the payer |
| `ExtendRefundAfter` | `extend_refund_after` | `contracts/escrow/src/refund_extension.rs` | Funded, an existing deadline not yet reached, strictly later new value, threshold 1; payer and the single releaser authorize |
| `RotateReleaser` | `rotate_releaser` | `contracts/escrow/src/releasers.rs` | Single-releaser escrows; caller is the current releaser, payer consents, new releaser differs from the current one and from the stored payee |
| `RotateReleaserWithApprovals` | `rotate_releaser_with_approvals` | `contracts/escrow/src/releasers.rs` | At least `threshold` current members approve (the outgoing one counts); replaces one member, size and threshold unchanged; new is not a member or the stored payee |
| `TopUp` | `top_up` | `contracts/escrow/src/top_up.rs` | Original payer only, `Funded` only, positive delta; `totalFunded` tracks created plus top-ups |
| `Settle` | `settle` | `contracts/escrow/src/settle.rs` | Single releaser and single payee, `0 <= payeeAmount <= amount`, remainder to `refund_to` only, release-time and acceptance gates honoured, terminal |
| `AdvanceLedger` | Soroban ledger timestamp | `contracts/escrow/src/lib.rs` | Represents time progression; the contract itself uses the ledger timestamp |

## Updating the model

When the contract changes any of the following, update this spec and re-run TLC:

- status transitions
- authorization rules
- timeout conditions
- acceptance gating
- release/refund eligibility
- payout recipient safety for single and split payees
- top-up guards and split-settlement amounts
- quorum settlement
| RefundDeadlineMonotonic | `extend_refund_after` | contracts/escrow/src/refund_extension.rs | The deadline only moves later, never earlier or to none |
| TimeoutStaysEnabled | `extend_refund_after` | contracts/escrow/src/refund_extension.rs | A reached deadline cannot be extended away |
| ReleaserRotationPreservesShape | rotation | contracts/escrow/src/releasers.rs | One member swapped; set size and threshold unchanged |
| PayoutDestinationSafety | release and refund actions | contracts/escrow/src/lib.rs | Release destinations stay inside the fixed payee set; refunds use only refund_to |

