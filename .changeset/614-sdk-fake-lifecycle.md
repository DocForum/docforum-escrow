---
"@docforum/escrow-sdk": minor
---

Add `accept`, `cancel`, `topUp`, and `transferPayee` with `failNext` support to
`FakeEscrowClient` (`@docforum/escrow-sdk/testing`), enforcing the contract's
lifecycle rules and error codes (issue #614).
