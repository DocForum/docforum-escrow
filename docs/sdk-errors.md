# SDK error handling

The SDK converts contract rejections and common RPC failures into
`EscrowError` subclasses exported from the package root. Contract errors
include the original numeric `code`; `ContractError` is the fallback for
codes added by a newer contract than the SDK knows about. Every converted
error retains the original thrown value in `cause`.

## Contract errors

The table below is generated from `contracts/escrow/src/errors.rs` and
`sdk/src/errors.ts`. Codes without a dedicated subclass throw `ContractError`
with `error.code` set to the numeric contract error code. Entries marked **No**
in the **Retry?** column represent permanent validation, authorization, or
state-machine rejections where repeating the same call cannot succeed.

<!-- BEGIN GENERATED CONTRACT ERRORS -->
| Code | Contract name | SDK class | Meaning | Retry? |
|---|---|---|---|---|
| 1 | `NotFound` | `NotFoundError` | The requested escrow ID does not exist. | No |
| 2 | `InvalidAmount` | `InvalidAmountContractError` | The amount is zero, negative, or otherwise invalid for the call. | No |
| 3 | `Unauthorized` | `UnauthorizedError` | The caller is not authorized to perform this action. | No |
| 4 | `NotFunded` | `NotFundedError` | The escrow is not in the Funded state. | No |
| 5 | `InvalidRefundAfter` | `InvalidRefundAfterError` | `refund_after` was not strictly in the future at creation — see docs/adr/0004: a deadline that has already passed would let anyone refund the escrow before the releaser could ever act. | No |
| 6 | `BalanceMismatch` | `BalanceMismatchError` | The contract's token balance didn't rise by exactly `amount` across `create_escrow`'s transfer (a lying or short-delivering token) — see docs/threat-model.md T5. | No |
| 7 | `ConditionRefTooLong` | `ContractError` | `condition_ref` exceeded the maximum allowed length (currently 64 bytes) — see docs/threat-model.md T10 and ROADMAP.md Phase E5. Bounded to keep storage and event costs predictable; reject at creation so no on-chain storage is wasted on an oversized ref. | No |
| 8 | `DisallowedToken` | `ContractError` | `token` is not in the immutable deploy-time allowlist. | No |
| 9 | `CallbackFailed` | `ContractError` | The opted-in payee callback returned an error or could not be invoked. The release transaction (including its transfer) rolls back. | Yes, after fixing the payee callback |
| 12 | `Overflow` | `ContractError` | An arithmetic operation overflowed. | No |
| 13 | `InvalidThreshold` | `ContractError` | The releaser set is empty, or `threshold` is 0 or larger than the number of releasers — see docs/adr/0007. | No |
| 14 | `TooManyReleasers` | `ContractError` | More than `MAX_RELEASERS` (10) addresses were supplied at creation. | No |
| 15 | `ThresholdNotMet` | `ContractError` | Fewer distinct approvals were supplied than the escrow's threshold, or a single releaser tried to settle a quorum escrow through the single-caller entry point. | Yes, with enough distinct approvals |
| 16 | `DuplicateApprover` | `ContractError` | The same address appeared twice in one approval list. Duplicates never count twice toward the threshold. | No |
| 17 | `DuplicateReleaser` | `ContractError` | The same address appeared twice in the releaser set at creation. | No |
| 18 | `AcceptanceRequired` | `ContractError` | The payee must accept the escrow before it can be released. | Yes, after payee accepts |
| 19 | `AcceptanceNotConfigured` | `ContractError` | Acceptance was called on an escrow that does not require acceptance. | No |
| 20 | `AlreadyAccepted` | `ContractError` | The payee has already accepted this escrow. | No |
| 21 | `InvalidRefundTo` | `ContractError` | `refund_to` was the escrow contract's own address — funds sent there on refund could never be moved again (docs/adr/0009). | No |
| 22 | `InvalidReleaseNotBefore` | `ContractError` | The configured release time is in the past or after the refund time. | No |
| 23 | `ReleaseTooEarly` | `ContractError` | Release was attempted before the configured time. | Yes, after release_not_before |
| 24 | `InvalidReleaser` | `ContractError` | The new releaser cannot be the escrow contract or payee. | No |
| 25 | `BatchTooLarge` | `ContractError` | A batch call was passed more than `MAX_BATCH_SIZE` items — see docs/adr/0012. Callers must chunk. Appended at the end so existing discriminants keep their on-chain values. | No |
| 26 | `NotPooled` | `ContractError` | `contribute`/`claim_refund`/`get_contribution` on a non-pooled escrow, or `get_pooled` on a non-pooled/unknown id — see docs/adr/0011. | No |
| 27 | `FundingDeadlinePassed` | `ContractError` | A contribution arrived after the pooled escrow's funding deadline. Late contributions can never be accepted: the round's outcome (release vs per-contributor refunds) is fixed at the deadline. | No |
| 28 | `FundingTargetReached` | `ContractError` | A contribution would push the pooled total past the funding target (overfunding is rejected, not accepted), the target is already met, or a refund was claimed on a fully funded pooled escrow. | No |
| 29 | `FundingIncomplete` | `ContractError` | `release` on a pooled escrow whose funded total is below the funding target — partial funding is never releasable. | Yes, once funding target is met |
| 30 | `RefundNotOpen` | `ContractError` | `claim_refund` before the funding deadline passed on a round that is still (or now fully) funded. Claims open only for a failed round. | Yes, after funding deadline (if target missed) |
| 31 | `AlreadyRefunded` | `ContractError` | The same contributor tried to claim a refund twice. | No |
| 32 | `NoContribution` | `ContractError` | `claim_refund` by an address with no recorded contribution. | No |
| 33 | `NotSupportedForPooled` | `ContractError` | `refund`/`refund_with_approvals`/`cancel`/`top_up` on a pooled escrow: pushing the whole pooled total to one address would violate per-contributor accounting. Pooled refunds are pull-based (`claim_refund`); pooled funding is `contribute`-only. | No |
| 34 | `InvalidFundingDeadline` | `ContractError` | The funding deadline was not strictly in the future at creation. | No |
| 35 | `InvalidFee` | `ContractError` | The optional protocol fee was misconfigured at creation: `bps` above [`MAX_FEE_BPS`] (10 %), a recipient equal to the escrow contract itself, or an amount that would overflow the fee math — see docs/adr/0010. | No |
| 36 | `Undeliverable` | `ContractError` | An outbound release transfer failed; the funded escrow remains retryable and may still use its refund path. | Yes, after recipient is fixed (or refund) |
| 37 | `InvalidNewPayee` | `ContractError` | `new_payee` is invalid: it is either the contract's own address or the payer's address. The contract address can never sign to accept a payout; the payer is excluded so a payer cannot redirect the release destination to themselves via a colluding payee. | No |
| 38 | `Paused` | `PausedError` | A deposit path was called while the emergency pause is on — see docs/adr/0011. | Yes, after contract is unpaused |
| 39 | `AlreadyPaused` | `ContractError` | `pause` on an already-paused contract. The transition did not happen, so no event is emitted. | No |
| 40 | `NotPaused` | `ContractError` | `unpause` on a running contract. The transition did not happen, so no event is emitted. | No |
| 41 | `InvalidPayeeList` | `ContractError` | The multi-payee split list is empty or malformed. | No |
| 42 | `TooManyPayees` | `ContractError` | The multi-payee split list exceeds the maximum allowed payees. | No |
| 43 | `DuplicatePayee` | `ContractError` | The same payee address appeared more than once in a split list. | No |
| 44 | `InvalidBasisPoints` | `ContractError` | Split basis points are invalid or do not sum to 10,000. | No |
| 45 | `SplitAmountOverflow` | `ContractError` | Computing a multi-payee split amount overflowed. | No |
| 46 | `InvalidRefundExtension` | `ContractError` | The refund deadline is absent, already elapsed, or the replacement deadline is not strictly later than the current one (issue #41). | No |
| 47 | `PoolInsufficient` | `ContractError` | The contract's token balance is below the requested stream payout. | Yes, once balance covers payout |
| 48 | `NotStreamed` | `ContractError` | `withdraw`/`get_vesting` on an escrow without a schedule. | No |
| 49 | `InvalidVestingSchedule` | `ContractError` | Invalid start/end order or cliff outside the schedule bounds. | No |
| 50 | `NothingToWithdraw` | `ContractError` | No vested amount is left to withdraw. | Yes, after more tokens vest |
| 51 | `StreamTopUpUnsupported` | `ContractError` | Streams have a fixed total; `top_up` is rejected. | No |
| 52 | `InvalidSettlementAmount` | `ContractError` | A split settlement amount is outside the escrowed range. | No |
| 53 | `SettlementNotSupported` | `ContractError` | `settle` on a streamed (vesting) or multi-payee split escrow: those have their own settlement rules, so use `release`/`refund`. | No |
| 54 | `AttesterNotConfigured` | `ContractError` | `release_with_attestation` was called on an escrow with no `attester` configured (Phase E5, issue #42). | No |
| 55 | `ScheduleTooEarly` | `ScheduleTooEarlyError` | `fund_next` before the next period is due (issue #115). | Yes, once next period is due |
| 56 | `ScheduleComplete` | `ScheduleCompleteError` | `fund_next` after every period was funded (issue #115). | No |
| 57 | `ScheduleCancelled` | `ScheduleCancelledError` | `fund_next` or a second `cancel_schedule` on a cancelled schedule (issue #115). | No |
| 58 | `AllowanceExhausted` | `AllowanceExhaustedError` | The payer's allowance for this contract is below one period's amount — or has expired, which reads as zero (issue #115). | Yes, after payer approves allowance |
| 59 | `InvalidSchedule` | `InvalidScheduleError` | A schedule with a zero period or zero total periods (issue #115). | No |
| 60 | `DuplicateConditionRef` | `DuplicateConditionRefError` | A uniqueness-enabled creation used an already-indexed pair. Use `get_unique_escrow` to recover the original escrow id. | No |
| 61 | `InvalidReleaseDeadline` | `InvalidReleaseDeadlineError` | The release deadline was not strictly after the funding deadline at creation (issue #288). | No |
| 2100 | `NotMilestone` | `ContractError` | `release_milestone` or `get_milestones` called on an escrow without a milestone schedule (issue #21). | No |
| 2101 | `InvalidMilestoneSchedule` | `ContractError` | Milestone schedule is empty, exceeds `MAX_MILESTONES`, has a non-positive tranche, overflows, or does not sum to `amount` (issue #21). | No |
| 2102 | `InvalidMilestoneIndex` | `ContractError` | Milestone tranche index is out of bounds (issue #21). | No |
| 2103 | `MilestoneAlreadyReleased` | `ContractError` | The requested milestone tranche was already released (issue #21). | No |
| 2104 | `MilestoneTopUpUnsupported` | `ContractError` | Milestone escrows have a fixed schedule total; `top_up` is rejected (issue #21). | No |
| 4501 | `SplitPayeeTransferUnsupported` | `ContractError` | `transfer_payee` was called on a split escrow. Its payout shares are fixed at creation, so there is no single claim to reassign (issue #45). | No |
| 5600 | `TokenCapExceeded` | `ContractError` | A deposit path would leave the escrow above the deploy-time per-token maximum amount (issue #56, provisional code; maintainers assign the final code). | No |
| 11700 | `MigrationNotAllowed` | `ContractError` | The escrow can't be migrated: it isn't `Funded`, its terms are invalid, or it is pooled, streamed or milestone-based (issue #117). | No |
| 11701 | `MigrationInvalidSource` | `ContractError` | This deployment doesn't trust the source contract (issue #117). | No |
<!-- END GENERATED CONTRACT ERRORS -->

## SDK and RPC errors

| Class | Meaning |
|---|---|
| `ContractError` | Fallback for any contract error without a dedicated subclass (or added by a newer contract); inspect `code`. |
| `SimulationFailure` | Transaction simulation failed. |
| `SubmissionFailure` | Transaction submission failed. |
| `RequestTimeoutError` | An RPC operation timed out. |
| `NetworkMismatchError` | The configured network passphrase does not match the RPC network. |

Existing calls need no changes. Catch the typed subclasses where an
integrator needs different recovery or messaging:

```ts
import { EscrowClient, NotFundedError, ContractError } from "@docforum/escrow-sdk";

try {
  await client.release({ escrowId, caller });
} catch (error) {
  if (error instanceof NotFundedError) {
    // The escrow has already been released or refunded.
  } else if (error instanceof ContractError) {
    // Preserve a useful fallback for errors introduced by a newer contract.
    console.error("Contract error code:", error.code);
  } else {
    throw error;
  }
}
```

The error classes are additive API surface; existing promise rejection
behavior remains, with more specific `Error` instances in place of generic
SDK/RPC errors. To regenerate the code-to-name mapping after changing the
Rust contract error enum, run `node sdk/scripts/check-contract-errors.mjs`.
CI runs the same script with `--check` and fails when generated data drifts.
