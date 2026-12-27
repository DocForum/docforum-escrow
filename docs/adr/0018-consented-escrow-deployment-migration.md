# ADR 0018 — Consented migration between escrow deployments

- **Status:** Accepted
- **Issue:** #117 (Phase E5)

## Decision

An ordinary `Funded` escrow may move from an old deployment to a new one only
when its payer and sole releaser authorize `export_to`. The quorum counterpart
requires the stored threshold of releasers plus the payer. The source calls the
destination's `import_from`; the destination accepts calls only from the trusted
sources its pause admin set, once, with `configure_migration_sources` (at most
10), and requires the source contract's authorization. An import is a deposit,
so a paused destination refuses it (ADR 0011). The destination checks the terms
as it would for a new escrow, then transfers the exact token
amount, stores the supplied terms under a fresh id, and updates its liability.

Soroban transaction atomicity covers the nested import, token transfer, source
record removal, and liability changes. A failed validation or transfer leaves
both deployments unchanged. The old id receives a `Cancelled` tombstone because
the existing status enum has no historical “migrated” state; the migration
event carries the old and new ids.

The indexer and the SDK event decoders ignore the `migrate` action for now. A
migrated escrow keeps its last indexed state on the old deployment, and does
not appear on the new one until its next lifecycle event. Read `get_status` and
`get_escrow` from the contracts when that matters.

Pooled, streamed and milestone escrows are rejected by this first protocol. They
have additional contributor, vesting or tranche records that cannot be safely reconstructed
from one `EscrowData` payload. They need a separate versioned payload and
migration design rather than a partial transfer.

## Deployment guidance

The existing testnet deployments predate `export_to` and cannot export. An
integrator must continue tracking their contract ids and settle existing
escrows on the old deployment. For a new deployment, configure the old address
with `configure_migration_sources` immediately after deployment; never use an
empty or broad source list. This one-time call exists separately because
Soroban constructors cannot be overloaded without breaking the existing
constructor ABI.
