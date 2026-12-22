# Integrator Guide: Escrow Creation Entry Points & Options Matrix

This guide documents the creation entry points available in `docforum_escrow`
and the specific options supported by each function.

Because contract entry points take explicit arguments, different entry points
support different combinations of features. Integrators can consult this matrix
to select the correct creation function or SDK call for their integration needs.

---

## 1. Feature Support Matrix

The table below lists each on-chain creation entry point and whether it supports
individual creation options:

| Entry Point | `fee_recipient` / `fee_bps` | `refund_to` | `notify_payee` | `release_not_before` | Payee acceptance | Releaser quorum (`threshold` > 1) | Unique ref (`unique_ref`) | Batch items | Matching SDK Method |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `create_escrow` | Yes | Yes | Yes | No | No | No (1-of-1) | No | No | `client.createEscrow(...)` |
| `create_escrow_release_time` | Yes | Yes | Yes | Yes | No | No (1-of-1) | No | No | `client.createEscrow({ releaseNotBefore, ... })` |
| `create_escrow_with_acceptance` | No | Yes | No | No | Yes | No (1-of-1) | No | No | `client.createEscrow({ requiresAcceptance: true, ... })` |
| `create_escrow_with_releasers` | No | Yes | Yes | No | No | Yes (M-of-N) | No | No | `client.createQuorumEscrow(...)` |
| `create_escrow_with_uniqueness` | Yes | Yes | Yes | No | No | No (1-of-1) | Yes | No | `client.createEscrow({ unique: true, ... })` |
| `create_escrow_with_attester` | No | Yes | Yes | No | No | No (1-of-1) | No | No | Contract invocation ([#75](https://github.com/DocForum/docforum-escrow/issues/75)) |
| `create_split_escrow` | Yes | Yes | Yes | No | No | No (1-of-1) | No | No | Contract invocation ([#72](https://github.com/DocForum/docforum-escrow/issues/72)) |
| `create_escrows` | No | No | No | No | No | No (1-of-1) | No | Yes (up to 16; `MAX_BATCH_SIZE` in `contracts/escrow/src/constants.rs`) | `client.createEscrows(...)` |
| `create_streamed_escrow` | No | No | No | No | No | No (1-of-1) | No | No | `client.createStreamedEscrow(...)` |
| `create_pooled_escrow` | No | No | No | No | No | No (1-of-1) | No | No | `client.createPooledEscrow(...)` |
| `create_pooled_quorum_escrow` | No | No | No | No | No | Yes (M-of-N) | No | No | Contract invocation |
| `create_pooled_release_deadline` | No | No | No | No | No | No (1-of-1) | No | No | `client.createPooledEscrow({ releaseDeadline, ... })` |
| `create_schedule` | No | No | No | No | No | No (1-of-1) | No | No | `client.createSchedule(...)` |

> **Notes on specialized entry points:**
> - `create_escrow_with_attester` accepts an optional ed25519 `attester` public key (`Option<BytesN<32>>`) in addition to the single `releaser`, enabling offline-signed releases via `release_with_attestation`.
> - `create_pooled_quorum_escrow` accepts `releasers` and `threshold` (M-of-N) like `create_escrow_with_releasers`, combined with pooled multi-payer funding and `funding_deadline`.
> - `create_schedule` records a recurring funding schedule; each period escrow created by `fund_next` uses fixed options: a single `releaser` (1-of-1), `refund_after` derived from `now + refund_after_seconds` when `refund_after_seconds` is set, no protocol fee (`fee_recipient`/`fee_bps` omitted), no `refund_to`, and no payee callback (`notify_payee = false`).

---

## 2. Unsupported / Incompatible Combinations & Workarounds

Some feature combinations cannot be combined in a single escrow creation call today:

1. **Payee Acceptance + Protocol Fee:**
   - *Constraint:* `create_escrow_with_acceptance` does not accept `fee_recipient` or `fee_bps`.
   - *Workaround:* If a protocol fee is required, use `create_escrow` without payee acceptance and enforce acceptance off-chain before invoking `release`, or structure fee settlement as a separate step.

2. **Payee Acceptance + Release Time (`release_not_before`):**
   - *Constraint:* Neither `create_escrow_release_time` nor `create_escrow_with_acceptance` support both options.
   - *Workaround:* Use `create_escrow_with_acceptance`, and have the off-chain releaser verify the current timestamp before signing and submitting `release`.

3. **Releaser Quorum (M-of-N) + Protocol Fee:**
   - *Constraint:* `create_escrow_with_releasers` does not take fee parameters.
   - *Workaround:* Collect protocol fees at deposit time upstream in the integrator service, or deduct fees from payer/payee through off-chain ledger arrangements.

4. **Batch Creation (`create_escrows`) + Advanced Options:**
   - *Constraint:* `CreateItem` only takes `(payee, token, amount, condition_ref, releaser, refund_after)`, and each call accepts at most `MAX_BATCH_SIZE` = 16 items (`contracts/escrow/src/constants.rs`; `MAX_SETTLE_OPS` = 12 applies to `settle_many`). Options such as `refund_to`, fees, acceptance, or release timestamps are not supported in batch items.
   - *Workaround:* Call individual creation methods (`createEscrow`) concurrently using `Promise.all` or sequential transactions if custom refund destinations or fees are needed.

5. **Pooled Escrows + Fees / Custom Refund Destination:**
   - *Constraint:* Pooled escrows aggregate contributions from multiple payers. Refunds are strictly pro-rata to individual contributors; fees and custom `refund_to` are not supported.

6. **Recurring Schedules (`create_schedule`) + Fixed Period Options:**
   - *Constraint:* Each period escrow funded via `fund_next` is created with a single `releaser`, `refund_after` computed from `refund_after_seconds`, no protocol fee, no custom `refund_to`, and no payee callback (`notify_payee = false`).
   - *Workaround:* If individual periods require fees, quorum release, or payee callbacks, create standalone escrows with `createEscrow` or `createQuorumEscrow` per billing cycle.

---

## 3. SDK Parameter Mapping Reference

When using `@docforum/escrow-sdk`, the client routes internally to the appropriate entry point:

- **`client.createEscrow(params: CreateEscrowParams)`**:
  - Automatically selects `create_escrow_with_acceptance` when `requiresAcceptance: true`.
  - Automatically selects `create_escrow_release_time` when `releaseNotBefore` is provided.
  - Automatically selects `create_escrow_with_uniqueness` when `unique: true`.
  - Otherwise uses `create_escrow`.
  - *Validation:* Throws an error client-side if incompatible combinations (such as `requiresAcceptance` combined with `releaseNotBefore`, `notifyPayee`, or fees) are passed.
- **`client.createQuorumEscrow(params: CreateQuorumEscrowParams)`**:
  - Invokes `create_escrow_with_releasers`.
- **`client.createEscrows(items: BatchCreateItem[])`**:
  - Invokes `create_escrows` (automatically chunking batches larger than `MAX_BATCH_SIZE` = 16).
- **`client.createStreamedEscrow(params: CreateStreamedEscrowParams)`**:
  - Invokes `create_streamed_escrow`.
- **`client.createPooledEscrow(params: CreatePooledEscrowParams)`**:
  - Automatically selects `create_pooled_release_deadline` when `releaseDeadline` is provided; otherwise invokes `create_pooled_escrow`.
- **`client.createSchedule(params: CreateScheduleParams)`**:
  - Invokes `create_schedule`.
