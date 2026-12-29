# Soroban resource profile

Issue #319. `cargo bench --bench resource_profile` measures the Soroban native
budget for one successful call to each profiled public function and writes it
as JSON, and `scripts/check-resource-baseline.py` fails CI when a measured cost
regresses past `threshold_percent` in `benchmarks/baseline.json`. Each call uses
a fresh environment. Fixtures are prepared before measurement and vary by
entry point: bounded inputs use their supported maximum where applicable, and
read-only entry points are measured as local Soroban simulations. These native
host measurements are not ledger fee quotes.

This replaces the earlier source-size heuristic, which compared a function's
source text with the baseline, so a change that doubled a function's cost while
shrinking its source passed.

## Running the profile

```bash
cd contracts/escrow
cargo bench --bench resource_profile -- --out ../../benchmarks/resource-profile.json
cd ../..
python3 scripts/check-resource-baseline.py
```

`--out <path>` writes the JSON snapshot to a file; without it the JSON goes to
stdout and the human-readable table to stderr. `benchmarks/resource-profile.json`
is generated and gitignored: it is the message, `benchmarks/baseline.json` is
the reviewed record.

The snapshot looks like this:

```json
{"format": 1, "profile_method": "…", "runs": 2, "functions": {
  "create_escrow": {"cpu_instructions": 605159, "memory_bytes": 207783}}}
```

### Determinism

The bench profiles every function `--runs` times (default 2, one fresh
environment each) and exits non-zero when two runs disagree, naming the
function and both numbers. CI runs the profile, so a measurement that isn't
deterministic cannot be compared with the baseline: two matching runs are what
make the check meaningful. `--runs 1` skips the comparison for local
experiments and prints a warning.

## Current baseline

`benchmarks/baseline.json` (format 3) holds, per function, the measured
`cpu_instructions` and `memory_bytes`, plus `threshold_percent` — the allowed
regression on either number (20% today). The check fails a measured increase
past the threshold, fails when a baselined function is no longer measured, and
fails when the profile measures a function the baseline doesn't know, so a new
public function arrives with a reviewed cost.

| Function | CPU instructions | Memory bytes |
|---|---:|---:|
| `accept` | 212,686 | 100,362 |
| `cancel` | 485,561 | 159,733 |
| `cancel_schedule` | 158,321 | 68,032 |
| `create_escrow_with_attester` | 606,422 | 208,599 |
| `create_schedule` | 167,334 | 69,359 |
| `create_streamed_escrow` | 690,360 | 249,402 |
| `fund_next` | 914,884 | 283,347 |
| `get_schedule` | 104,540 | 53,118 |
| `get_vesting` | 179,023 | 99,335 |
| `release_with_attestation` | 912,742 | 158,492 |
| `withdraw` | 605,712 | 221,731 |
| `claim_refund` | 501,393 | 170,130 |
| `close_failed_round` | 146,099 | 55,982 |
| `contribute` | 666,204 | 233,697 |
| `create_escrow` | 605,159 | 207,783 |
| `create_escrow_release_time` | 605,398 | 208,065 |
| `create_escrow_with_acceptance` | 605,155 | 207,751 |
| `create_escrow_with_options` | 604,392 | 207,519 |
| `create_escrow_with_releasers` | 603,447 | 207,583 |
| `create_escrow_with_uniqueness` | 683,299 | 242,328 |
| `create_escrows` | 8,960,447 | 2,116,299 |
| `create_pooled_escrow` | 260,838 | 118,160 |
| `create_pooled_quorum_escrow` | 311,620 | 128,198 |
| `create_pooled_release_deadline` | 261,075 | 118,442 |
| `create_split_escrow` | 712,025 | 256,066 |
| `extend_refund_after` | 227,543 | 106,500 |
| `get_allowed_tokens` | 57,252 | 21,944 |
| `get_contribution` | 83,977 | 37,047 |
| `get_escrow` | 133,493 | 70,697 |
| `get_escrows` | 3,358,804 | 1,960,260 |
| `get_statuses` | 6,247,738 | 1,686,785 |
| `get_pooled` | 81,072 | 36,525 |
| `get_status` | 69,319 | 32,351 |
| `get_unique_escrow` | 57,555 | 30,427 |
| `next_escrow_id` | 63,058 | 27,815 |
| `pause` | 86,391 | 28,102 |
| `refund` | 518,404 | 164,093 |
| `refund_with_approvals` | 493,285 | 161,157 |
| `release` | 494,516 | 167,610 |
| `release_split_8` | 2,213,647 | 500,618 |
| `release_with_approvals` | 498,995 | 167,819 |
| `rotate_releaser` | 238,106 | 109,567 |
| `rotate_releaser_with_approvals` | 615,616 | 236,316 |
| `settle` | 868,584 | 236,971 |
| `settle_many` | 10,445,336 | 2,335,616 |
| `solvency` | 168,457 | 76,963 |
| `top_up` | 647,481 | 213,230 |
| `transfer_payee` | 194,541 | 89,906 |
| `unpause` | 87,250 | 27,950 |

## Updating the baseline

Raising the baseline is a review decision, never something CI does implicitly.
It takes the script and a note, and the note goes into the diff:

```bash
cd contracts/escrow
cargo bench --bench resource_profile -- --out ../../benchmarks/resource-profile.json
cd ../..
python3 scripts/update-resource-baseline.py --note "why this cost is accepted"
```

The script prints the old and new cost for every function. `--dry-run` shows the
new file without writing it; `--drop <function>` removes a function that left the
profile (for example a removed entry point) and `--threshold <percent>` changes
the allowed regression. A baseline move must be explained in the PR
description — what got more expensive and why it's accepted — so a reviewer
sees the trade instead of a diff that silently absorbs it.

## Cost drivers

| Function | Main cost drivers |
|---|---|
| `create_escrow` | Auth, token balance reads and transfer, `EscrowData` and status writes |
| `create_escrow_release_time` | Same as `create_escrow`; validates and stores the release timestamp |
| `create_escrow_with_acceptance` | Same as `create_escrow`; validates and stores the acceptance flag |
| `create_escrow_with_options` | Same as `create_escrow`; decodes `EscrowOptions` and runs the shared creation checks |
| `create_escrow_with_releasers` | Token balance reads and transfer, releaser-set validation, `EscrowData` and status writes |
| `create_escrow_with_uniqueness` | Fee/callback creation path plus the payer-scoped uniqueness index write |
| `create_split_escrow` | Eight-payee validation and share storage, maximum fee, token transfer, callback configuration |
| `accept` | Auth, `EscrowData` read/write, acceptance event |
| `get_status` | One persistent entry read and enum decode; previously read and decoded full `EscrowData` |
| `get_escrow` | Persistent full-record read, decode, and return-value serialization |
| `get_escrows` | Up to 24 full-record reads, decodes, and return-value serialization |
| `next_escrow_id` | Instance counter read and instance TTL extension |
| `get_unique_escrow` | Payer/reference uniqueness-index read |
| `get_pooled` | Pooled configuration read and return-value serialization |
| `get_contribution` | Contribution lookup with pooled-record fallback checks |
| `get_allowed_tokens` | Immutable instance allowlist read and serialization; output grows with configured list size |
| `rotate_releaser` | Two auth checks, `EscrowData` read/write, releaser vector update, event |
| `rotate_releaser_with_approvals` | Ten approval checks, payer auth, releaser-set rewrite and event |
| `top_up` | Auth, escrow and pooled-key reads, token balance reads and transfer, `EscrowData` write |
| `release` | Auth, escrow and pooled-key reads, `EscrowData` and status writes, token transfer |
| `release_split_8` | Eight payee transfers, maximum-fee transfer, callback, escrow/status writes and event |
| `release_with_approvals` | Releaser auth checks and membership validation, escrow/pool reads, status writes, token transfer |
| `settle` | Fee, payee and refund transfers, callback, escrow/status writes and event |
| `extend_refund_after` | Payer and releaser auth, escrow write, TTL extension and event |
| `refund` | Auth, escrow and pooled-key reads, `EscrowData` and status writes, token transfer |
| `refund_with_approvals` | Releaser auth checks and membership validation, escrow/pool reads, status writes, token transfer |
| `create_escrows` | One payer auth, then per item: token balance read and transfer, `EscrowData` and status writes, created event |
| `settle_many` | One caller auth, then per op: escrow/pool reads, releaser check, fee and payout transfers, optional payee callback, status write, event |
| `create_pooled_escrow` | Pause read, allowlist read, validation, auth, `EscrowData`, status and pooled-config writes, event |
| `create_pooled_quorum_escrow` | Same pooled creation path plus ten-member releaser-set validation and storage |
| `create_pooled_release_deadline` | Pooled creation plus validation and storage of a release deadline |
| `contribute` | Pause read, escrow and pooled reads, auth, token transfer with exact balance-delta check, contribution and escrow writes |
| `claim_refund` | Auth, escrow, pooled and contribution reads, contribution and escrow writes, token transfer |
| `close_failed_round` | Escrow and pooled reads, escrow reclaim, status write and terminal-state event |
| `cancel` | Auth, escrow read, acceptance checks, `EscrowData` and status writes, token transfer |
| `transfer_payee` | Auth, escrow read/write, payee-transfer event |
| `pause` / `unpause` | Auth, pause-admin read, pause-flag write, event |
| `solvency` | Cross-contract token balance read plus the summed `Liability` entry |

Creation is dominated by token balance reads, transfer, auth, and the
persistent record writes. The status index adds one persistent write. The
settlement paths load and write `EscrowData`, authorize the caller, and
transfer tokens; synchronizing the status index adds another persistent
write. `get_status` reads only the compact status enum, while `get_escrow` reads
the full record because it returns that record to callers.

Moving `NextId` to a persistent entry was measured separately and increased
creation costs further, so that candidate was rejected and `NextId` remains
in instance storage.

The status index trades more writes and one persistent entry per escrow for a
much cheaper status read. The contract behavior and public API are unchanged.
The added storage key is a layout change: per ADR 0005, deploy new WASM under a
new testnet contract ID and let existing escrows settle under their original
contract.

## Remaining entry-point headroom

The added fixtures use the maximum fee for split creation and settlement,
eight distinct split payees, ten releasers for quorum rotation and pooled
quorum creation, and 24 full-size funded records for `get_escrows`. The named
`release_split_8` case has eight recipients, the maximum fee, and a successful
callback to the first payee.

| Scenario | CPU instructions (400M) | Memory (40 MiB) | Other measured usage |
|---|---:|---:|---|
| `create_split_escrow` | 712,025 (0.18%) | 256,066 (0.6%) | 724 event bytes; 8 writes / 2,860 write bytes |
| `create_pooled_quorum_escrow` | 311,620 (0.08%) | 128,198 (0.3%) | 800 event bytes; 5 writes / 2,048 write bytes |
| `release_split_8` | 2,213,647 (0.55%) | 500,618 (1.2%) | 2,612 event bytes; 14 writes / 2,584 write bytes |
| `rotate_releaser_with_approvals` | 615,616 (0.15%) | 236,316 (0.6%) | Ten-member set, all ten approvals |
| `get_escrows` | 3,358,804 (0.84%) | 1,960,260 (4.7%) | 26 in-memory ledger entries (6.5% of 400); 37,740-byte return |
| `get_statuses` | 6,247,738 (1.56%) | 1,686,785 (4.0%) | 130 in-memory ledger entries (32.5% of 400); 3,596-byte return |
| `create_streamed_escrow` | 690,360 (0.17%) | 249,402 (0.6%) | Cliffed stream fixture |
| `withdraw` | 605,712 (0.15%) | 221,731 (0.5%) | Full-vesting withdraw fixture |
| `get_vesting` | 179,023 (0.04%) | 99,335 (0.2%) | Cliffed-stream read fixture |
| `create_schedule` | 167,334 (0.04%) | 69,359 (0.2%) | Maximum 64-byte condition reference |
| `fund_next` | 914,884 (0.23%) | 283,347 (0.7%) | Final-period funding fixture |
| `cancel_schedule` | 158,321 (0.04%) | 68,032 (0.2%) | Payer cancellation fixture |
| `get_schedule` | 104,540 (0.03%) | 53,118 (0.1%) | Schedule read fixture |
| `create_escrow_with_attester` | 606,422 (0.15%) | 208,599 (0.5%) | Maximum 64-byte condition reference |
| `release_with_attestation` | 912,742 (0.23%) | 158,492 (0.4%) | Deterministic ed25519 fixture |

The split creation and pooled-quorum creation use about 5% of the
16,384-byte events-plus-return limit after allowing 16 bytes for the returned
id. Split release uses about 16% after the same conservative return allowance,
leaving about 84% headroom. CPU, memory, writes and event payloads for these
single calls are below their limits.

`get_escrows` is the exception for output size. Its 24 maximum-shaped records
serialize to 37,740 bytes with no emitted events, more than twice the
16,384-byte events-plus-return transaction limit. Its 26 in-memory footprint
entries use 6.5% of the 400-entry limit, leaving 93.5% headroom for ledger
entries. The local native-budget simulation reports CPU, memory and footprint,
but the test host does not enforce the return-value size cap. This profile
therefore does not verify that a 24-record response fits a submitted
transaction; the size finding is recorded without changing
`MAX_GET_ESCROWS`. The entry point has no configured token-count cap either,
so `get_allowed_tokens` uses a populated two-address allowlist, matching the
largest existing repository fixture; its return size grows with the immutable
deployment configuration.

Excluding `get_escrows` and `release_split_8`, the other new entry points stay
below 1% of the CPU and memory limits in their measured fixtures. Read-only
rows also report their serialized return and in-memory ledger-entry counts on
the bench's stderr output.

## Worst-case batches vs Mainnet limits

The batch fixtures use the most expensive configuration each entry point
accepts. `create_escrows` takes `MAX_BATCH_SIZE` (16) items, each with a
distinct payee, the 64-byte maximum `condition_ref` and a `refund_after`
deadline set; the entry point fixes one releaser per item by shape, so there
is no wider releaser set to measure. `settle_many` releases `MAX_SETTLE_OPS`
(12) escrows, each created with the maximum protocol fee (`MAX_FEE_BPS` =
1,000), an opted-in payee callback (a real contract payee, so the
cross-contract `on_escrow_released` invoke is metered) and the 64-byte maximum
`condition_ref`. A ten-address releaser set cannot be combined with a fee at
creation — only `create_escrow*` takes one — so the releaser-heavy shape is
measured separately.

The Soroban test environment enforces Mainnet's per-invocation limits on
every run, so a batch that exceeds any of them fails here too. The table
reports the modelled footprint and its share of the limits from docs/adr/0012
(events include the return value):

| Batch | Ops | CPU instructions (400M) | Memory | Write entries (200) | Write bytes (132,096) | Event bytes (16,384 incl. return) |
|---|---:|---:|---:|---:|---:|---:|
| `create_escrows` | 16 | 8,960,447 (2.2%) | 2,116,299 | 37 (18.5%) | 18,636 (14.1%) | 10,944 + return |
| `settle_many` (fee + callback) | 12 | 10,445,336 (2.6%) | 2,335,616 | 40 (20.0%) | 4,844 (3.7%) | 11,424 + return |
| `settle_many` (10 releasers) | 12 | 6,937,643 (1.7%) | 1,528,107 | 28 (14.0%) | 2,156 (1.6%) | 12,432 + return |

The events budget is the tightest limit in every case. With the return
allowance (16 bytes per id or result plus 64 bytes of overhead, the same
allowance the `tests/create_escrow.rs` and `tests/settle_many.rs` headroom
tests use) a worst-case batch keeps 31.2% headroom for `create_escrows`,
28.7% for the fee + callback `settle_many` and 22.6% for the ten-releaser
shape. The bench prints these footprints on stderr (`events_bytes`,
`write_entries`, `write_bytes`); only CPU and memory go into the baseline.
Settled escrows remove their record (ADR 0013), which is why `settle_many`
writes far fewer bytes than `create_escrows` stores.

The ten-releaser batch emits a bigger state event (the full releaser set)
while the fee batch spends more CPU on two token transfers and the callback,
so the fee + callback shape is the CPU worst case and the ten-releaser shape
is the events worst case; both stay under 80% of the events budget.
