---
file: ARCHITECTURE_ESSENTIALS.md
section: React hooks (issue #126)
---
- `useEscrowActions` also wraps `transferPayee(escrowId, newPayee)` and
  `extendRefundAfter(escrowId, newDeadline)`, plus
  `prepareExtendRefundAfter` / `signExtendRefundAfter` /
  `submitExtendRefundAfter` for a payer and releaser on different machines
  (issue #562). Successful sends invalidate the escrow detail query, and
  `InvalidNewPayee` / `InvalidRefundExtension` resolve as typed precondition
  results. The hooks package version is 0.2.0 (additive).
- The SDK's lifecycle call union supports `extend_refund_after` and
  `EscrowPreconditionCode` includes `InvalidRefundExtension` (issue #562).
