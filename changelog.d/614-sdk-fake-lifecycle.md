Issue #614 (Phase E6): added `accept`, `cancel`, `topUp` and `transferPayee`
with `failNext` support to `FakeEscrowClient` (`@docforum/escrow-sdk/testing`),
enforcing contract error codes (`AcceptanceNotConfigured`, `AlreadyAccepted`,
`AcceptanceRequired`, `InvalidNewPayee`, `NotSupportedForPooled`,
`Unauthorized`, `NotFunded`, `InvalidAmount`) and drop-in method compatibility
with `EscrowClient`.
