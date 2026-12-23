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
- `top_up` by the original payer while `Funded`, tracked in `totalFunded` (created amount plus all top-ups)
- Split settlement via `settle` for single-releaser, single-payee escrows: `payeeAmount` to the payee, the remainder to `refund_to`, under the same release-time and acceptance gates as `release`
- Fund conservation across creation, top-ups and split payouts: paid to payee plus paid to refund plus still held equals created plus top-ups
- Authorization checks for the releaser and timeout cases
- Mutual exclusion of cancel and release eligibility
- Same-ledger race windows where timeout refund and release can both become eligible at the same ledger time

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

The model checked successfully with TLC 2.19 (official release v1.7.4):

- 1635 states generated
- 492 distinct states found
- 0 states left on queue
- model checking completed without invariants or properties failing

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
| `TransferPayee` | `transfer_payee` | `contracts/escrow/src/payee_transfer.rs` | The current payee may change the stored payee while funded; payout destinations remain the conserved `payeeSet`, and the new payee cannot be the payer |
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
| PayoutDestinationSafety | release and refund actions | contracts/escrow/src/lib.rs | Release destinations stay inside the fixed payee set; refunds use only refund_to |

