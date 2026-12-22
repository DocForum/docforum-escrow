Phase E6: completed the Go SDK pooled-escrow surface to match the contract.
`CreatePooledEscrowParams` gained an optional `ReleaseDeadline` field (routing
to `create_pooled_release_deadline` when set and keeping `create_pooled_escrow`
when nil), and `Client` gained `CloseFailedRound` (`close_failed_round`) and
`CreatePooledQuorumEscrow` (`create_pooled_quorum_escrow`) with
`CreatePooledQuorumEscrowParams`. Unit tests, integration tests and
`sdk-go/README.md` were updated accordingly.
