# DocForum escrow event indexer

This SubQuery project indexes the escrow contract's `created`, `released`,
`refunded` and `cancelled` snapshots, plus the narrower events that change one
field of a stored escrow without republishing a snapshot (`pay_xfer`, `rotate`,
`top_up`, `accepted`, `contrib`, `claimed`, `settled`,
`refund_deadline_extended`) and the recurring schedule events
(`schedule` `created`, `funded`, `cancel`). SubQuery owns its cursor and
canonical-chain rollback behavior; unknown event topics are ignored. No endpoint
is deployed or hardcoded for consumers: testnet is the default, and local
quickstarts or futurenet are configured with environment variables. Run your
own indexer against Stellar testnet.

## Pin and codegen policy

The SubQuery packages and the runner versions in `project.ts` are pinned to
exact versions: no `*` and no ranges. `package-lock.json` is committed, so a
build resolves the same tree everywhere. Bump the four versions together
(`package.json` devDependencies and the two constants in `project.ts`) and
commit the regenerated lockfile in the same PR.

`package.json` also overrides `vm2`, the sandbox SubQuery runs the mappings in,
because `@subql/node-core` pins a version with known sandbox escapes. Drop the
override once SubQuery ships a fixed version. The Docker images in
`docker-compose.yml` bundle their own copy, so the override does not reach them.

The generated entity classes under `src/types/` and the generated
`project.yaml` are **not** committed: `subql codegen` writes them, and CI runs
codegen before building. Run it yourself after changing `schema.graphql` or
`project.ts`:

```sh
npm run codegen
```

The mapping imports its entities through `src/entities.ts`, which re-exports
`./types`, so the mapping has one entity dependency that unit tests can replace
with in-memory fakes. `src/subql-globals.d.ts` pulls in SubQuery's ambient
`store`/`logger` declarations that the generated entities reference.

## Configure and run

Set `DOCFORUM_ESCROW_CONTRACT_ID` to the contract you deployed and
`DOCFORUM_START_LEDGER` to its deployment ledger. The network is chosen with:

| Variable | Meaning | Default |
| --- | --- | --- |
| `DOCFORUM_NETWORK_PASSPHRASE` | Exact passphrase used as the SubQuery `chainId` | Testnet (`Test SDF Network ; September 2015`) |
| `DOCFORUM_HORIZON_URL` | Archive-capable Horizon endpoint | `https://horizon-testnet.stellar.org` |
| `DOCFORUM_RPC_URL` | Soroban RPC endpoint | `https://soroban-testnet.stellar.org` |
| `DOCFORUM_ALLOW_MAINNET` | Opt-in for the public passphrase | unset |

Set the passphrase and both endpoint variables for a non-testnet network; the
endpoint defaults stay testnet so a misspelled variable name cannot silently
move the indexer to a different network. Then run:

```sh
npm install
npm run codegen
npm run build
npm run start -- --db-host localhost --db-user postgres --db-pass postgres
```

Run a local PostgreSQL instance before starting the node, then run
`npm run query` in a second terminal. The query service exposes GraphQL at
`http://localhost:3000`. Pass its URL to `EscrowIndexerClient`:

```ts
import { EscrowIndexerClient } from "@docforum/escrow-sdk";

const indexer = new EscrowIndexerClient({ endpoint: process.env.ESCROW_INDEXER_URL! });
const page = await indexer.listEscrows({ first: 50 });

// Everything a given address is the payer or payee of:
const mine = await indexer.listEscrows({ payer: address, first: 50 });
```

Pass `payer` and/or `payee` to restrict a page to one address's escrows
(ADR 0015). `EscrowIndexerClient.listEscrows` also accepts `status` and `token`
filters. All four filter the `Escrow` entity's indexed fields and **combine with
AND**; there is no on-chain `list_by_payer` / `list_by_payee`.

`status` is one status or a non-empty list, mapped to the PostGraphile `equalTo`
or `in` filter:

```ts
// "My open escrows in USDC"
await indexer.listEscrows({ payer: address, status: "Funded", token: usdc });
// Everything that has settled
await indexer.listEscrows({ status: ["Released", "Refunded"] });
```

`listEscrowEvents(escrowId, { first, after })` returns an escrow's history from
the `EscrowEvent` entity as `{ action, transactionHash, ledger }` nodes, oldest
ledger first (ties broken by row id), for an escrow history page:

```ts
const history = await indexer.listEscrowEvents(7n, { first: 50 });
```

## Indexes and schema changes

`Escrow.payer`, `Escrow.payee`, `Escrow.status`, `Escrow.token` and
`EscrowEvent.escrowId` carry `@index` directives, so the common
`listEscrows` filters and per-escrow history lookups use indexes instead of a
sequential scan. `EscrowEvent.timestamp` records the ledger close time from
the SubQuery event's `ledgerClosedAt` field, so history views do not need an
RPC lookup per row.

**A schema change requires a reindex.** SubQuery creates the PostgreSQL
tables and indexes from `schema.graphql` during codegen/migration. After
pulling a schema change, stop the indexer node, drop the indexer's database (or
point `--db-schema` at a fresh schema), and start again from
`DOCFORUM_START_LEDGER`. Rows indexed with the older schema do not have the new
columns or indexes until the schema is recreated and the events are replayed.

### Docker Compose

To run PostgreSQL, `subql-node-stellar`, and `subql-query` together without
installing Postgres locally, build the project once and start the Compose stack:

```sh
export DOCFORUM_ESCROW_CONTRACT_ID="<deployed contract id>"
export DOCFORUM_START_LEDGER=<deployment ledger>

npm ci
npm run codegen
npm run build
docker compose up
```

The GraphQL endpoint and playground are served at `http://localhost:3000`.
Network settings (`DOCFORUM_NETWORK_PASSPHRASE`, `DOCFORUM_HORIZON_URL`,
`DOCFORUM_RPC_URL`, `DOCFORUM_ALLOW_MAINNET`) are passed through to the node
and default to Stellar testnet; the mainnet guard in `src/network.ts` still
applies inside the container. `docker-compose.yml` uses throwaway local
credentials (`postgres`/`postgres`) — do not reuse them outside local
development.

To point the Compose stack at a local `stellar/quickstart --local` container on
your host, set the quickstart endpoints using `host.docker.internal` (on Linux,
add `--add-host=host.docker.internal:host-gateway` or share a Docker network):

```sh
export DOCFORUM_NETWORK_PASSPHRASE="Standalone Network ; February 2017"
export DOCFORUM_HORIZON_URL="http://host.docker.internal:8000"
export DOCFORUM_RPC_URL="http://host.docker.internal:8000/rpc"
export DOCFORUM_ESCROW_CONTRACT_ID="<deployed contract id>"
export DOCFORUM_START_LEDGER=<deployment ledger>

npm run codegen
npm run build
docker compose up
```

### Local quickstart

A local quickstart is just another passphrase and pair of endpoints. For the
standard `stellar/quickstart --local` container (Horizon on port 8000, RPC at
`/rpc`):

```sh
docker run --rm -d -p 8000:8000 stellar/quickstart --local

export DOCFORUM_NETWORK_PASSPHRASE="Standalone Network ; February 2017"
export DOCFORUM_HORIZON_URL="http://localhost:8000"
export DOCFORUM_RPC_URL="http://localhost:8000/rpc"
export DOCFORUM_ESCROW_CONTRACT_ID="<deployed contract id>"
export DOCFORUM_START_LEDGER=<deployment ledger>
```

Use the quickstart's RPC path if yours differs (some versions expose
`/soroban/rpc`). Point `DOCFORUM_ESCROW_CONTRACT_ID` at the contract deployed
to that quickstart — `scripts/deploy --dry-run` records one locally without
touching tracked files. No source edit is needed to switch networks.

### Mainnet guard

The public passphrase (`Public Global Stellar Network ; September 2015`) and
the public-network endpoints (`horizon.stellar.org`, `soroban.stellar.org`,
or any host labelled `mainnet`/`pubnet`) are refused at project load unless
`DOCFORUM_ALLOW_MAINNET` is exactly `true`. Values such as `1`, `yes`, `TRUE`
or `true ` do not count, surrounding whitespace in the passphrase or endpoint
values is ignored, and a typo in either variable name leaves the testnet
default in place. This mirrors the SDK's `allowMainnet` opt-in and enforces
hard rule 4.

Do not point this project at mainnet before the repository's security review.

## GraphQL entities

`Escrow` contains the latest state. `EscrowEvent` retains each state transition
with its transaction hash and ledger. `Contribution` keeps one record per
contributor of a pooled escrow.

Lifecycle snapshots include the complete current escrow record, including the
releaser set, quorum threshold, callback/acceptance flags and acceptance
timestamp. Each non-lifecycle event updates only the field it carries:

| Topic | Payload | Field updated |
|---|---|---|
| `pay_xfer` | `(old_payee, new_payee)` | `payee` |
| `rotate` | `(old_releaser, new_releaser)` | `releasers` |
| `top_up` | `(amount, updated_amount)` | `amount` |
| `accepted` | `(payee, accepted_at)` | `acceptedAt` |
| `contrib` | `(payer, amount, funded)` | `amount` (new funded total) |
| `claimed` | `(contributor, refund_amount)` | `amount` (less the refund) |
| `settled` | `(payee_amount, payer_amount)` | `status` → `Released`, plus `payeeAmount`/`payerAmount` |
| `refund_deadline_extended` | map of `old_deadline`, `new_deadline` | `refundAfter` (`new_deadline`) |

`EscrowEvent.timestamp` is the ledger close time (a `Date`), taken from
SubQuery's `ledgerClosedAt` on the event; an event with a missing or invalid
close time is not added to `EscrowEvent` history. `updatedLedger` records the
ledger of the last applied change. An event older
than that ledger (a replay or an out-of-order delivery) is recorded in
`EscrowEvent` history but never overwrites newer fields — including a replayed
older `settled` event, which can neither reopen a settled escrow nor replace a
newer recorded split. Events for an escrow created before the indexer's start
ledger have no stored record, so they are skipped rather than creating a partial
one: set the start ledger no later than the contract deployment.

`Escrow` and `EscrowEvent` also carry nullable `payeeAmount`/`payerAmount`
(added for issue #593): set only by a `settled` event, they make a split
settlement visible on the latest record and in the event history without
re-deriving it from the stored amount.

### Recurring schedules

`RecurringSchedule` holds each recurring funding schedule (issue #115,
ADR 0015), keyed by its schedule id, from the contract's
`("schedule", action, schedule_id)` events:

| Topic | Payload | Effect |
|---|---|---|
| `schedule` `created` | `(payer, payee, token, amount, period_seconds, total_periods, first_due)` | Stores the schedule with `periodsFunded` 0, `nextDue` = `first_due`, `cancelled` false |
| `schedule` `funded` | `(escrow_id, periods_funded, next_due)` | Sets `periodsFunded` and `nextDue`, and links the period escrow |
| `schedule` `cancel` | `(payer, periods_funded)` | Sets `cancelled` |

The `created` payload carries no `condition_ref`, releaser or refund window, so
the schedule entity has none of them; each period escrow's own snapshot does.
`payer` and `payee` are indexed, so "all active schedules for this payer" is a
`recurringSchedules` query filtered on `payer` and `cancelled: false`.

Each funded period is a normal escrow, created by `fund_next` through the usual
creation path, and its `Escrow` record gets `scheduleId`; the field is null for
every other escrow, so "which escrows belong to schedule 7" is an `escrows`
query filtered on `scheduleId`. `fund_next` publishes the period escrow's
`ESCROW` `created` snapshot and then the `funded` event in the same
transaction, and the link works whichever the indexer processes first:
`funded` also writes a `SchedulePeriod` record (keyed by the escrow id, with
the schedule id and the period number), and a new escrow's first snapshot picks
the link up from it. Later snapshots never clear `scheduleId`, and setting it
does not change the escrow's `updatedLedger`.

`periods_funded` grows by exactly one per `fund_next`, so it orders `funded`
events, even two in one ledger: an older or replayed one never rewinds
`periodsFunded` or `nextDue`. A replayed `created` leaves a stored schedule as
it is, and a cancel is final. Events for a schedule created before the start
ledger have no schedule record to update, but its period escrows are still
linked. Schedule events are not escrow transitions, so they are not recorded in
`EscrowEvent`.

### Pooled escrows: `Contribution`

The escrow's `amount` is only the pool total, so who funded it is kept
separately: one `Contribution` per contributing address, keyed
`<escrowId>-<contributor>`, with `escrowId` and `contributor` indexed so a pool
page can list its contributors and an address can find its own record
(`getByEscrowId` / `getByContributor`) without a `get_contribution` call per
address.

| Topic | Effect on the record |
|---|---|
| `contrib` | `amount` increases by the event's delta (the payload carries the amount this payer added, not the pool total) |
| `claimed` | `refunded` becomes `true` |

A `Contribution` is only written for an escrow the indexer already has, so the
same start-ledger skip applies. It follows the escrow's ordering guard
(`updatedLedger`: an older event never moves a record a newer one already
applied) and also stores the `lastEventId` it folded in, so an exactly replayed
event is a no-op instead of double-counting the contribution.

## Tests

```sh
npm test
```

Vitest, fully offline: `tests/mappings.test.ts` covers both the 12- and 13-field
snapshot layouts, every non-lifecycle handler (including `settled` and
`refund_deadline_extended`), the ordering guard, the
missing-record skip and malformed payloads, and the three schedule events,
including the period escrow link with the snapshot processed before and after
`funded` in the same ledger, using in-memory fakes for the generated entities.
