Issue #612 (Phase E5): added four integration tests in
`contracts/releaser-account/tests/escrow_integration.rs` that run the releaser
account's `__check_auth` against the real escrow contract with signed,
enforced auth entries (not `mock_all_auths`): the account refunding a funded
escrow, `rotate_releaser` handing the escrow to a new releaser with the payer
co-signing (after which the account can no longer release), the per-window cap
(a third release in a window fails with `RateLimited` and succeeds once the
window rolls), and the account refusing a call on an escrow other than its
configured `escrow()`. Test-only change: no contract or SDK surface change, so
no `docs.d/` or `contract-changes.d/` fragment is needed.
