---
"@docforum/escrow-sdk": minor
---

Add the `extend_refund_after` call to the lifecycle prepare/sign/submit flow
(issue #562) so the payer and releaser can extend a refund deadline on
different machines. `extendRefundAfter` now runs the same client-side
preconditions by default (`checkPreconditions: false` opts out), and
`EscrowPreconditionCode` adds `InvalidRefundExtension`. Additive surface; no
contract change.
