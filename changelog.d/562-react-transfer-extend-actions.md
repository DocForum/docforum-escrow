Issue #562 (Phase E6): `@docforum/escrow-react` 0.2.0 adds `transferPayee`
and `extendRefundAfter` actions to `useEscrowActions`. The direct extend path
uses one signer for both roles; the prepared flow
(`prepareExtendRefundAfter`, `signExtendRefundAfter`,
`submitExtendRefundAfter`) hands the portable prepared call between parties
without keeping a second signature in React state. Both actions refresh the
escrow detail query on success and map `InvalidNewPayee` and
`InvalidRefundExtension` to typed precondition results. The SDK's
`LifecycleCall` gained `extend_refund_after` and `EscrowPreconditionCode`
gained `InvalidRefundExtension`, so the SDK gets an additive minor changeset.
No contract change.
