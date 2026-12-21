Issue #607 (Phase E7): recorded the first reference load-test run in
`docs/performance.md`, for 250 escrows at 1 and 20 channels against a local
Quickstart, with the machine, image digest, CLI version and commit.

Getting a run to start at all needed two fixes. `scripts/load/src/run.ts`
built its `EscrowClient` without `allowHttp`, so the harness threw
"Cannot connect to insecure Soroban RPC server" against the loopback RPC it
is designed for, even though its own `makeServer` already allows HTTP. And
the documented setup derived the native asset contract id with
`contract id asset` but never deployed it, so every `create_escrow`
simulation failed with `Error(Storage, MissingValue)`; the missing
`contract asset deploy` step is now in the doc.

The measurement itself is the interesting part. Settlement scales with
`--channels` roughly linearly (0.88 → 1.20 → 2.83 → 7.20 op/s at 1, 2, 4
and 20 channels), but creation stays flat near 0.8 op/s at every channel
count, which is about one successful create per ledger. Every creation path
writes the same instance-storage counter, `DataKey::NextId`, and two
transactions writing one ledger entry cannot both apply in a ledger. That
explanation fits the data and the code but has not been isolated
experimentally, so it is written up as open rather than settled, as
bottleneck 6 in `docs/performance.md`.

Two things worth knowing when reading the logs: a create that fails
on-chain surfaces as `TypeError: ... (reading 'switch')` from the Stellar
SDK parsing an absent return value, which hides the real error; and at 20
channels on a 2 vCPU host the RPC returns `-32004 preflight queue full`
before the contract is the limit.

The ROADMAP item for issue #132 is corrected in place but deliberately left
unticked: the spec asks for 2,000 escrows, and the `--channels 20` row is
not a clean run (234 of 250 creates failed). Both want a larger host.
