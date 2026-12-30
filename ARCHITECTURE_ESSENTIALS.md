# ARCHITECTURE_ESSENTIALS.md — docforum-escrow

## Stack
- **Contract**: Rust, Soroban SDK, targeting Stellar testnet first, mainnet
  only after a real security review (not yet scheduled — see ROADMAP.md).
- **SDK**: TypeScript, wraps `@stellar/stellar-sdk` + generated contract
  bindings, published as `@docforum/escrow-sdk` on npm.
- No database. No server. This repo ships a contract + a client library —
  nothing here runs as a persistent service.

## Contract surface
```
__constructor(allowed_tokens: Vec<Address>, pause_admin: Address, token_caps: Vec<TokenCap>)    // immutable token allowlist (empty = allow all) + the one pause custodian + per-token escrow amount caps (empty = no caps; absent token = uncapped, ADR 0019); no setter, no upgrade
get_allowed_tokens() -> Vec<Address>   // IMPLEMENTED (issue #299) — read-only immutable deploy-time allowlist (empty = any token)
pause(caller) -> result                // IMPLEMENTED (Phase E5, ADR 0011) — custodian only; blocks every deposit path, never release/refund
unpause(caller) -> result              // IMPLEMENTED (Phase E5, ADR 0011) — custodian only; re-opens new deposits
is_paused() -> bool                    // IMPLEMENTED (Phase E5, ADR 0011) — read-only pause flag
get_pause_admin() -> Option<Address>   // IMPLEMENTED (Phase E5, ADR 0011) — read-only custodian address
version() -> String    // semantic contract version; source revision and Soroban SDK version are embedded as WASM metadata
create_escrow(payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps) -> escrow_id   // Phase E5 callback + sponsored refund destination (ADR 0009) + optional protocol fee (ADR 0010); the fee is not yet on testnet
create_split_escrow(payer, payees, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps) -> escrow_id // at most 8 unique recipients; positive shares total 10,000 bps; release pays the fee-free net with rounding dust to the last recipient (ADR 0014)
create_escrow_release_time(..., fee_recipient, fee_bps) -> escrow_id   // single-releaser creation with an earliest release time; accepts the same optional fee pair
create_escrow_with_acceptance(..., requires_acceptance, refund_to) -> escrow_id   // optional payee acceptance gate; deployed on testnet
accept(escrow_id, payee) -> ()   // payee-authorized, one-time acceptance before release; deployed on testnet
cancel(escrow_id, payer) -> ()   // payer-authorized, only while Funded + requires_acceptance + not yet accepted; funds to refund_to, status Cancelled (ADR 0010); not deployed yet
create_escrow_with_releasers(payer, payee, token, amount, condition_ref, releasers, threshold, refund_after, notify_payee, refund_to) -> escrow_id // IMPLEMENTED (Phase E5, issue #119, ADR 0007) — M-of-N, deployed on testnet
create_escrow_with_attester(payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, attester) -> escrow_id // Phase E5, issue #42 — like create_escrow, plus an optional ed25519 attester key
release_with_attestation(escrow_id, signature) -> () // Phase E5, issue #42 — releases on a signed off-chain attestation; anyone may submit, the signature is the authority
get_status(escrow_id) -> EscrowStatus  // enum: Funded | Released | Refunded | Cancelled — IMPLEMENTED + LIVE ON TESTNET (Phase E1); also answers for settled ids from the `Status` entry that outlives the record (ADR 0013)
get_escrow(escrow_id) -> EscrowData    // read-only, Funded escrows only (NotFound once settled, ADR 0013): payer, payee, token, amount, condition_ref, status, releasers, threshold, refund_after, refund_to, fee_recipient, fee_bps — IMPLEMENTED (Phase E4 + E5; `releaser` became `releasers`+`threshold` in #119)
release(escrow_id, caller) -> result   // IMPLEMENTED (Phase E2) — a releaser, threshold must be 1, only while Funded
release_with_approvals(escrow_id, approvers) -> result   // IMPLEMENTED (Phase E5, issue #119, ADR 0007) — >= threshold distinct releasers, each authorizing this invocation
settle(escrow_id, caller, payee_amount) -> result   // IMPLEMENTED (Phase E5, split settlement) — single releaser only, funded only; pays payee_amount (0..=amount, else InvalidSettlementAmount 35) to payee and the rest to refund_to; applies the release-time and acceptance gates
refund(escrow_id, caller) -> result    // releaser (threshold 1), stored payee voluntarily while Funded, or anyone after timeout; always pays stored `refund_to` (ADR 0009/0010)
refund_with_approvals(escrow_id, approvers) -> result    // IMPLEMENTED (Phase E5, issue #119) — same approval rules as release_with_approvals
settle_many(caller, ops: Vec<(escrow_id, Release|Refund)>) -> Vec<Result<(), Error>> // IMPLEMENTED (Phase E5, issue #29, ADR 0012) — caller authorizes once; each op gets exactly the checks of release/refund against that escrow's own releasers; best-effort, one result per op in input order (Err = untouched; same escrow twice → second NotFunded); a post-transfer failure (payee callback) reverts the whole batch; at most MAX_SETTLE_OPS = 12 (BatchTooLarge)
top_up(escrow_id, payer, amount) -> result // IMPLEMENTED (issue #26) — original payer only, funded state only; emits `top_up`
transfer_payee(escrow_id, current_payee, new_payee) -> result // IMPLEMENTED (Phase E5, issue #45) — current payee only, funded state only, single-payee escrows only (a split answers SplitPayeeTransferUnsupported); new_payee may not be the contract address or the payer; rotation tool, not key-loss recovery
create_pooled_escrow(creator, payee, token, funding_target, condition_ref, releaser, funding_deadline) -> escrow_id // IMPLEMENTED (Phase E5, issue #113, ADR 0011) — pooled escrow; amount starts at 0, `funding_target` > 0 and a strictly-future `funding_deadline` are fixed at creation
create_pooled_quorum_escrow(creator, payee, token, funding_target, condition_ref, releasers, threshold, funding_deadline) -> escrow_id // IMPLEMENTED (issue #290) — pooled M-of-N settlement; same funding, allowlist and pause gates as create_pooled_escrow; release_with_approvals/settle_many only after full funding
contribute(escrow_id, payer, amount) -> () // IMPLEMENTED (issue #113) — permissionless before the deadline, up to the target only; balance-delta verified (`transfer_in_exact`) and recorded per payer, accumulating across repeats
claim_refund(escrow_id, contributor) -> () // IMPLEMENTED (issue #113) — pull-based refund, contributor's own auth, only from a failed round (deadline passed, target unmet), pays exactly the recorded amount once (`AlreadyRefunded` after)
get_pooled(escrow_id) -> PooledData  // read-only: funding_target, funding_deadline — errors NotPooled (26) on non-pooled ids
get_contribution(escrow_id, contributor) -> Option<Contribution> // read-only: one contributor's record (amount, refunded); None if never contributed
rotate_releaser(escrow_id, caller, new_releaser) -> result // IMPLEMENTED (issue #23) — single-releaser escrow only; current releaser and payer authorize; funded only
solvency(token) -> (balance, liabilities) // IMPLEMENTED (Phase E5, issue #39) — read-only; liabilities = sum of `amount` over Funded escrows in `token`, kept in persistent `Liability(token)` (TTL re-extended on every write) and updated in the same invocation as every create/top_up/contribute (+) and release/refund/cancel/claim_refund (−)
create_schedule(payer, payee, token, amount, condition_ref, releaser, refund_after_seconds, period_seconds, total_periods, first_due) -> schedule_id // IMPLEMENTED (Phase E5, issue #115, ADR 0015) — recurring escrows funded through SEP-41 allowances; payer authorizes once, any keeper funds due periods; payer may cancel
fund_next(schedule_id) -> escrow_id // IMPLEMENTED (Phase E5, issue #115) — keeper-triggered; pulls exactly one period amount with transfer_from under the payer's allowance and creates a normal escrow; fails early, on exhaustion, or when complete/cancelled
cancel_schedule(schedule_id, payer) -> () // IMPLEMENTED (Phase E5, issue #115) — payer only; period escrows already created are unaffected
get_schedule(schedule_id) -> RecurringSchedule // read-only schedule record
create_escrow_with_uniqueness(..., fee_recipient, fee_bps, unique_ref) -> escrow_id // IMPLEMENTED (issue #47) — optional persistent `(payer, condition_ref)` index; duplicate attempts return `DuplicateConditionRef`, and `get_unique_escrow` recovers the original id; legacy creation remains unchanged
create_escrows(payer, items: Vec<CreateItem>) -> Vec<escrow_id> // IMPLEMENTED (ADR 0012) — batch of single-releaser creations; payer authorizes once for the whole call; atomic (any invalid item reverts every escrow, ids returned in input order); at most MAX_BATCH_SIZE = 16 items (BatchTooLarge)
create_streamed_escrow(payer, payee, token, amount, condition_ref, releaser, refund_after, schedule: VestingSchedule) -> escrow_id // IMPLEMENTED (issue #44, ADR 0012) — payer-authorized via create_escrow; fixed total vesting linearly; schedule needs start < end and any cliff within [start, end] (InvalidVestingSchedule)
get_vesting(escrow_id) -> VestingInfo // IMPLEMENTED (issue #44, ADR 0012) — read-only: schedule, total, vested, withdrawn and claimable amounts; claimable is 0 once settled, and a settled stream stays readable; NotStreamed on a non-streamed id, NotFound on an unknown one
withdraw(escrow_id, payee) -> amount // IMPLEMENTED (issue #44, ADR 0012) — stored payee only, funded streams only; pays the vested-but-unwithdrawn amount and lowers the escrow amount and token liability by the same figure; NothingToWithdraw when none is claimable
extend_refund_after(escrow_id, new_deadline) -> () // IMPLEMENTED (issue #41, ADR 0004) — funded, single-releaser escrow only (threshold != 1 → ThresholdNotMet); payer and the releaser both authorize; needs an existing deadline that has not passed and a strictly later new_deadline (InvalidRefundExtension); emits `refund_deadline_extended`
rotate_releaser_with_approvals(escrow_id, approvers, old_releaser, new_releaser) -> () // IMPLEMENTED (issue #294, ADR 0009) — quorum counterpart of rotate_releaser; funded only; >= threshold distinct current releasers (the outgoing one counts) plus the payer authorize; new_releaser may not already be a member, the contract or the payee (InvalidReleaser); set size and threshold unchanged
create_pooled_release_deadline(creator, payee, token, funding_target, condition_ref, releaser, funding_deadline, release_deadline: Option<u64>) -> escrow_id // IMPLEMENTED (issue #288, ADR 0011) — pooled creation with an optional release deadline strictly after funding_deadline (InvalidReleaseDeadline); blocked while paused; create_pooled_escrow calls it with None
close_failed_round(escrow_id) -> () // IMPLEMENTED (issue #289, ADR 0011) — permissionless, no auth; pooled escrows only, funded, after funding_deadline with the target unmet and zero contributions (RefundNotOpen otherwise); sets Refunded and emits the terminal `ESCROW` snapshot
next_escrow_id() -> u64 // IMPLEMENTED (issue #293) — read-only view of the id counter: the next id a creation entry point will assign; 0 on an untouched contract
get_escrows(ids: Vec<u64>) -> Vec<Option<EscrowData>> // IMPLEMENTED (issue #293) — read-only batch of get_escrow; None for unknown ids and settled ids whose record was reclaimed (ADR 0013); at most MAX_GET_ESCROWS = 24 ids (BatchTooLarge)
get_unique_escrow(payer, condition_ref) -> Option<escrow_id> // IMPLEMENTED — read-only lookup of the id indexed for a uniqueness-enabled (payer, condition_ref) pair; the index is kept through settlement and expires with its persistent storage TTL
```

The `docforum-escrow-interface` crate provides the Soroban-compatible
`EscrowClient`, `EscrowData`, `EscrowStatus` and `Error` types for Rust
contracts that call this surface. A calling contract must arrange auth for
the payer and releaser used by its nested invocation; the escrow contract
still enforces those roles on-chain.

## Events

The contract emits lifecycle events on every successful `create_escrow*`,
`release*` and `refund*` call (issue #9, addresses threat-model T7), but not
on `settle`, which publishes only its own `settled` event (below). Error
paths emit nothing — an event is a signal that a state change actually committed.

Lifecycle events share the same full-state snapshot shape used by the
indexer:

```
Topic:   ("ESCROW", action, escrow_id)
           action  ∈ { "created", "released", "refunded", "cancelled" }
           escrow_id : u64

Payload: (2, (payer, payee, token, amount, condition_ref, status),
          (releasers, threshold), (refund_after, refund_to), (release_not_before,
          requires_acceptance, accepted_at, notify_payee), payees, (fee_recipient, fee_bps), attester, spender)
```

The status value is the matching `Funded`, `Released`, `Refunded`, or
`Cancelled` symbol. The leading `2` is `EVENT_SCHEMA_VERSION`; fields are grouped because Soroban event
tuples support at most 13 values. `condition_ref` remains opaque: callers must not
put sensitive data in it (threat model T9).

Other emitted events (not lifecycle):
- `top_up`   — topic `("top_up", escrow_id)`,   payload `(added, new_total)`
- `rotate`   — topic `("rotate", escrow_id)`,   payload `(old_releaser, new_releaser)`
- `accepted` — topic `("accepted", escrow_id)`, payload `(payee, accepted_at)`
- `pay_xfer` — topic `("pay_xfer", escrow_id)`, payload `(old_payee, new_payee)`
- `contrib`  — topic `("contrib", escrow_id)`,  payload `(payer, amount, funded)`
- `claimed`  — topic `("claimed", escrow_id)`,  payload `(contributor, refund_amount)`
- `PayeeRefunded` — topic `("payee_refunded", escrow_id, payer, payee)`, payload `{ amount }`
- `Paused`/`Unpaused` — topic `("paused", admin)` / `("unpaused", admin)`, payload `{}`

No new contract-level role came in with the M-of-N work: `releasers` is
escrow data chosen by the payer at creation and immutable afterwards. There is
still no admin over funds, no owner and no upgrade path — OpenZeppelin's
upgradeable/access modules were evaluated and rejected in `docs/adr/0006`
precisely because they would add one. The one contract-level role is the
emergency-pause custodian (`pause_admin`, ADR 0011), whose only power is
refusing **new** deposits; it cannot release, refund, edit an escrow,
rotate a releaser or upgrade anything, and it never gates an outbound path.

**Emergency pause (Phase E5, `docs/adr/0011`):** one address fixed at
deployment by `__constructor` may set a flag that makes every deposit path
(`create_escrow` and its variants, plus `top_up`) fail with `Paused`
(error 38). That is its *only* power. `release`, `refund` (both the
releaser and timeout paths), `get_status` and `get_escrow` do not read the
flag, so a pause can never lock funds that are already escrowed — the
contract-side tests state that explicitly
(`contracts/escrow/tests/pause.rs`). `pause`/`unpause` require the
custodian's signature, are not idempotent (`AlreadyPaused`/`NotPaused`),
and emit `Paused`/`Unpaused` events. There is no timelock on either
direction and no unpause backdoor. Any future deposit path **must** apply
the same check in the same PR.

Pooled escrows (Phase E5, issue #113, `docs/adr/0011`) are additive: they
live behind `create_pooled_escrow` and two appended storage keys
(`Pooled(id)`, `Contribution(id, address)`), so `EscrowData` and every
existing entry point keep their exact meaning. Rules, all tested in
`contracts/escrow/tests/pooled.rs`: an explicit `funding_target` and
`funding_deadline` are fixed at creation; `contribute` is open to anyone
until the deadline and rejects anything past the target (overfunding is
rejected, not refunded); `release` (both paths) additionally requires
`funded == target` (`FundingIncomplete = 29`), so partial pools never
release — a successful pool releases its whole total to the payee; if
the deadline passes with the target unmet, the round is failed for good
and every contributor pulls back exactly their recorded amount via
`claim_refund`, independently and once each (`AlreadyRefunded = 31`),
with no contributor iteration anywhere (no cap by design — see ADR
0011 "Resource limits"). The push paths `refund`/`refund_with_approvals`/
`cancel`/`top_up` reject pooled escrows (`NotSupportedForPooled = 33`)
because they would route the pool to one address or grow it without a
record; pooled escrows have no `refund_after`. `get_status` keeps its
four-value settlement vocabulary — a failed round stays `Funded`; read
`get_pooled` + the ledger clock for funding state. New errors 26–34 are
append-only (ADR 0011 lists them).

The allowlist is fixed when the contract is deployed. `create_escrow`
rejects any token outside a non-empty list with `DisallowedToken` (error
code 8); an empty list preserves the prior open-token behavior. The
current testnet deployment includes the native XLM SAC and the
BalanceMismatch test token in its immutable allowlist; see
`docs/testnet-deployments.md`.

Linear vesting streams pay only accrued amounts, reduce outstanding token liabilities on withdrawal, and refund unvested funds to the stored refund destination.

`create_escrow`'s param order in code is `(payer, payee, token, amount, condition_ref, releaser, refund_after, notify_payee, refund_to, fee_recipient, fee_bps)`.
`notify_payee` opts a contract payee into `on_escrow_released(escrow_id,
amount)`; when true, the payee must authorize creation as well as the payer.
The quorum creation entry point has the same final callback flag. The SDK
option defaults to false. Callback failure rolls release back atomically;
see ADR 0005 for failure, gas, and stored-record compatibility.

The current contract surface (`create_escrow`, `get_status`, `get_escrow`,
`release`, `refund`, payee acceptance, M-of-N quorum, callbacks, and
sponsored refund destinations) is deployed on testnet as of 2026-10-20
(`docs/testnet-deployments.md`, latest entry) — including
a real timeout refund triggered by a non-releaser after its deadline, a
real `release` after the deadline, and real rejections of a
pre-deadline stranger refund (`Error(Contract, #3)`), a deadline already
in the past at creation (`Error(Contract, #5)`), and a second refund on
an already-settled escrow (`Error(Contract, #4)`). The Phase E1 and E2
deployments are superseded (their contract IDs predate the
`refund_after` param and `EscrowData` layout) and are kept only as
historical record.

`refund_after` is an optional unix timestamp in seconds set once at
creation (`docs/adr/0004`): after it passes **anyone** may call
`refund`, but the destination is unchanged — always the stored
`refund_to`, which is the `payer` unless set otherwise at creation —
and `release` is never gated by it, so the releaser can still release
after the deadline (whoever lands first wins). No `refund_after` means
behaviour is exactly what it was before: releaser-only refunds, forever.
The timeout is the answer to "what if the releaser's key is lost?" (threat
model T2): instead of locking funds permanently, a deadline lets anyone
return them.

`refund_to` (Phase E5, `docs/adr/0009`) is an optional address, set at
creation under the funder's (`payer`'s) auth, that every refund path pays
instead of `payer`. It is stored, immutable, never supplied at payout, and
may not be the contract itself (`InvalidRefundTo`); omitted, it equals
`payer` and behaviour is exactly as before. Invariant I1 is therefore
"release → stored `payee`, refund → stored `refund_to`". Make sure the
destination can hold the token: if the transfer to it fails, so does the
refund.

The optional protocol fee (`fee_recipient`/`fee_bps`, `docs/adr/0010`):
set once at creation, taken **off the top** at `release` —
`⌊amount × fee_bps ÷ 10 000⌋` to `fee_recipient`, the exact remainder to
`payee` — and never on `refund`, which always returns the full `amount`
to `refund_to`. `fee_bps` is capped at `MAX_FEE_BPS` = 1 000 (10 %) with
floor rounding; `fee_recipient` must not be the contract itself; both
params must be given together or both omitted, or creation fails with
`InvalidFee` (error 35). `create_escrow` and `create_escrow_release_time`
take the pair; the acceptance and M-of-N entry points record no fee. A
`top_up` grows the stored `amount`, so it grows the bps fee (the fee math
is re-checked before the top-up transfer). Both fields are readable from
`get_escrow`, and the `ESCROW` event snapshot carries them as one nested
`(fee_recipient, fee_bps)` pair, so payer and payee can check the exact
deal before relying on the escrow.

`release_with_approvals`/`refund_with_approvals` check that at least
`threshold` distinct releasers each authorized this exact invocation.
Approvals are never stored, so nothing can be replayed, and both work
only while the escrow is `Funded`. The payee-acceptance gate
(`docs/adr/0008`) only blocks release: refunds never need acceptance.

The contract decides **who** may call `release`/`refund`, never **why**:
`condition_ref` is opaque to it (`docs/adr/0001`).

`contracts/releaser-account/` provides an optional custom account to use as
the per-escrow `releaser`: an immutable escrow target plus an M-of-N set of
Ed25519 keys. Soroban authorization signatures cover the host-generated
payload, including the nonce and invocation context. The account rejects
authorization contexts other than one `release` or `refund` call on its
configured escrow. Signer additions/removals and threshold changes use a

The account also accepts one `rotate_releaser` context on its configured escrow when it is the context's `caller`; the payer's separate authorization remains required, and the rotation consumes one per-window operation slot (ADR 0008).

separate signed management digest bound to the account and a monotonic
management nonce. See [ADR 0005](docs/adr/0005-custom-releaser-account.md).

## TypeScript SDK surface (`sdk/`)
```ts
import { EscrowClient, Keypair } from "@docforum/escrow-sdk";

const client = new EscrowClient({ contractId }); // defaults: testnet RPC + passphrase
const client2 = new EscrowClient({ contractId, network: networks.testnet }); // named preset: RPC URL + passphrase + known contract ids
// networks.futurenet and networks.local are also available; custom networks (private quickstart) still work
// by passing explicit rpcUrl + networkPassphrase. Constructing with the mainnet passphrase throws
// unless allowMainnet: true is passed. With a preset (or verifyNetwork: true) the RPC's getNetwork
// passphrase is verified lazily and once (cached) before the first network call, never in the
// constructor; pass verifyNetwork: true with a custom rpcUrl so it cannot silently point at mainnet
// (verifyNetwork: false turns the check off). Plain-HTTP RPC needs allowHttp (networks.local sets it).
const { escrowId, txHash } = await client.createEscrow({ payer, payee, token, amount, conditionRef, releaser, refundAfter, notifyPayee: true, refundTo, feeRecipient, feeBps });
// Creation rejects offline with the matching contract error name, before any
// transaction is built: InvalidAmount (2), InvalidRefundTo (21), InvalidFee (35)
// and InvalidReleaseNotBefore (22) when releaseNotBefore is later than refundAfter.
// Recurring schedules (issue #468): createSchedule → { scheduleId, txHash }; getSchedule → RecurringSchedule;
// fundNext(scheduleId, { source }) → { escrowId, txHash } (keeper, no payer signature); cancelSchedule({ scheduleId, payer });
// approveScheduleAllowance({ payer, token, amount, expirationLedger }) (allowance is per payer + contract, shared by all schedules);
// pure scheduleState(schedule, ledgerTime) → "due" | "waiting" | "complete" | "cancelled"; scheduleAllowanceNeeded(schedule).
// Retry-safe creation (issue #469): createEscrow({ ..., unique: true }) → { escrowId, txHash, existing: false }
// or, on a duplicate (payer, conditionRef), { escrowId, txHash: undefined, existing: true, status }; mismatched terms throw
// UniqueEscrowMismatchError. client.getUniqueEscrow(payer, conditionRef) → bigint | undefined.
// Pooled (issue #470): createPooledEscrow({ ..., releaseDeadline }) → create_pooled_release_deadline (omitted: create_pooled_escrow);
// getPooled() → { fundingTarget, fundingDeadline, releaseDeadline? }; closeFailedRound(escrowId, { source }) → { txHash }.
await client.createQuorumEscrow({ payer, payee, token, amount, conditionRef, releasers, threshold, refundAfter, notifyPayee: true, refundTo }); // M-of-N, ADR 0007
await client.getStatus(escrowId);            // "Funded" | "Released" | "Refunded" | "Cancelled"
await client.getEscrow(escrowId);            // full stored record — incl. releasers + threshold + refundAfter, refundTo, so a payee can check the deal (docs/adr/0004/0007/0009, threat model T8)
await client.release({ escrowId, caller });  // { txHash } — caller: Keypair or SEP-43 Signer, must be a releaser and threshold must be 1
await client.releaseWithApprovals({ escrowId, approvers }); // { txHash } — one Keypair/Signer per approver (>= threshold, distinct)
await client.isPaused();                     // boolean — are new deposits blocked? release/refund are unaffected
await client.getPauseAdmin();                // custodian address set at deploy (docs/adr/0011)
await client.pause(caller);                  // { txHash } — caller: Keypair/Signer, must be the pause custodian
await client.unpause(caller);                // { txHash } — same authority; re-opens new deposits
await client.refund({ escrowId, caller });   // { txHash } — releaser (threshold 1), the stored payee voluntarily, or anyone after refundAfter
await client.refundWithApprovals({ escrowId, approvers });  // { txHash } — M-of-N refund
await client.getTokenInfo(token);           // { decimals, symbol, name } — cached token metadata read from the SEP-41 contract
client.getLedgerTime();                       // { closeTime, sequence, offsetMs } — latest ledger close time, cached ~5 s (issue #335)
await client.ledgerClockOffset();             // ledger time − local time in ms, for useEscrowTimeline({ ledgerTimeOffsetMs })
await client.getEvents({ fromLedger });      // { events, nextCursor } — decoded event page (typed variants)
const stop = client.subscribe(handler, { cursor, pollIntervalMs }); // serial polling; await handler for back-pressure
await client.createMilestoneEscrow({ payer, payee, token, amount, conditionRef, releaser, milestones }); // milestones: bigint[] tranches, validated client-side (sum == amount, all > 0); one escrow per tranche
await client.releaseMilestone({ escrow: group, milestoneIndex, caller }); // releases that tranche's escrow, once
await client.refundMilestone({ escrow: group, milestoneIndex, caller }); // refunds that tranche's escrow, same rules as refund
await client.getMilestones(group);           // [{ index, amount, escrowId, status: "unreleased" | "released" | "refunded" }]
await client.estimate({ source, method, args }); // { resourceFee, inclusionFee, total, minResourceFee } — simulation only, 20% resource buffer
client.guardSponsorship(signedXdr);          // { ok, reasons, invokedContracts } — every op + contract auth entry must target this escrow
client.feeBump(signedXdr, sponsor, { maxFee, baseFee? }); // { xdr, fee, innerTxHash } — throws MaxFeeExceededError, never overshoots the cap
client.prepareCreateEscrow({ payer: publicKey, ... });       // { xdr, hash, validUntilLedger, source, authSigners, authValidUntilLedger } — unsigned, no secret key (issue #58)
client.submitSigned(signedXdr, { expectedHash?, feeBumpSigner?, maxFee? }); // { txHash, innerTxHash, escrowId? } — throws PreparedTransactionExpiredError / StaleSequenceError / SignedTransactionMismatchError
client.prepareRelease({ escrowId, releaser }); client.prepareRefund(...);  // unsigned, for cold keys / multisig releasers; ~1 day window (issue #59)
client.mergeSignatures([signedXdr, ...]);                         // one envelope from separately signed copies; rejects a different transaction
// Channel accounts (issue #132): one in-flight transaction per source key.
// Used by scripts/load/ and exported for integrators doing volume.
import { ChannelAccountPool } from "@docforum/escrow-sdk";
const pool = new ChannelAccountPool(channelKeypairs);
await pool.run(async (channel) => client.createEscrow({ payer: channel, releaser: channel.publicKey(), ... }));
client.signAuthEntries(preparedXdr, keypair, { validUntilLedger? }); // when source != releaser; returns { xdr, hash, signedEntries }
client.canRelease({ escrowId, caller });      // { ok, reasons } — no signature, no transaction; reasons[0] is the contract's error (issue #332)
client.canRefund({ escrowId, caller });       // { ok, reasons } — also covers the payee-voluntary and timeout refund paths
```

Milestones are an SDK-level grouping, not a contract entry point: the
deployed contract is single-tranche, so `createMilestoneEscrow` creates one
ordinary escrow per tranche, tags its `conditionRef` as
`<conditionRef>#m<i+1>/<n>`, and returns the ids. Each tranche therefore
settles independently, release/refund act per tranche, and creation is one
transaction per tranche. `validateMilestoneSchedule` checks the schedule
(positive tranches summing exactly to `amount`, i128-safe) before the first
RPC call and throws `MilestoneScheduleError`; a tag that would exceed the
64-byte `condition_ref` limit is rejected the same way. A failure partway
through throws `MilestoneEscrowPartialError`, which carries the ids of the
tranches already funded so the caller can release or refund them.

`refundTo` on `createEscrow` and `createQuorumEscrow` is optional too (default: the payer) and
`getEscrow` returns it as `refundTo`.
`feeRecipient`/`feeBps` on `createEscrow` are optional as one atomic pair
(both or neither; `feeBps` is an integer `0..=MAX_FEE_BPS`, i.e. at most
10 %), validated client-side before any transaction is built. At release
the floored bps share goes to `feeRecipient` and the remainder to the
payee; refunds never take a fee. `getEscrow` returns
`feeRecipient`/`feeBps` (`undefined` = no fee), and `MAX_FEE_BPS` mirrors
the contract's cap (docs/adr/0010).

Amounts are raw `bigint` in the token's smallest unit. `sdk/src/amounts.ts`
exports `parseAmount(value, decimals)` and `formatAmount(amount, decimals)`
plus `getTokenInfo(token)` (cached `decimals`/`symbol`/`name` read from the
token contract). Parsing is locale-independent and strict: no floats, no
exponent notation, no thousands separators, no negatives, and more
fractional digits than `decimals` is rejected rather than rounded. Never
assume 7 decimals — read them from the token, since arbitrary SEP-41 tokens
may differ.

`estimate` never signs or submits; it simulates against the client's RPC
and reports stroops. `guardSponsorship` is the pre-sponsorship check for
transactions that come from someone else: it rejects foreign contract
invocations, non-invocation operations, contract-address auth entries
pointing elsewhere, and already-bumped envelopes, while allowing the
account auth entries (payer/releaser) a legitimate escrow call carries.
`feeBump` charges `baseFee × (inner operations + 1)` and validates the
cap before building the envelope, so a fee spike fails loudly instead of
silently costing more than the sponsor agreed to.
Event results are a discriminated union on `type`: lifecycle events expose their type and escrow id; every other contract event (`topUp`, `accepted`,
`rotated`, `payeeTransferred`, `contributed`, `claimed`, `payeeRefunded`, `settled`, `refundDeadlineExtended`, `paused`, `unpaused`) has decoded fields
(issue #327); unrecognized topics or payloads are `type: "unknown"` with decoded topic values and payload. Persist the
last handled event's cursor to resume; an expired RPC history cursor throws
`EventCursorExpiredError`. These helpers require the contract lifecycle
events tracked by issue #9; the current deployment does not emit them.

SDK failures are exposed as typed `EscrowError` subclasses. Contract
rejections include their numeric `code` and a named class (`NotFoundError`,
`UnauthorizedError`, `NotFundedError`, and others); future unknown contract
codes remain a generic `ContractError`. Simulation, submission, timeout,
and network-passphrase mismatch failures have separate classes. Original
exceptions are retained as `cause`. See `docs/sdk-errors.md` for migration
examples.
`refundAfter` on `createEscrow` is optional (unix seconds, must be strictly
in the future or the contract rejects with `InvalidRefundAfter`); omit it
for no timeout, which behaves exactly as this contract did before the
param existed.
`MAX_RELEASERS` (10) and `MAX_CONDITION_REF_LENGTH` (64) mirror the contract's
bounds client-side so callers fail fast. `getEscrow()` returns
`releasers: string[]` and `threshold: number` (`releaser: string` was replaced
in SDK 0.5.0 when the contract's `EscrowData` changed).
On the pause custodian: it is the one contract-level role in the design, and
it is deliberately weaker than the contract-level admin ADR 0002 rejected —
it cannot release, refund, edit an escrow, rotate a releaser, or upgrade
anything, so its worst case is "no new deposits on this contract id"
(threat model T12), never "someone's money is stuck". For mainnet, pass a
Stellar multisig account (e.g. 2-of-3) as `pause_admin`; `require_auth`
honours that account's own thresholds, so no contract change is needed.
Because the constructor is the only place the address is set, changing
custodians means deploying a new contract id.

`sdk/src/generated/contract-client.ts` is machine-generated
(`stellar contract bindings typescript --wasm ...`) — never hand-edit it;
regenerate it whenever the contract's public signatures/types change. CI now
enforces that: `.github/workflows/ci.yml`'s `sdk-bindings` job rebuilds the
WASM, regenerates with the CLI version pinned in `scripts/stellar-cli-version`,
and diffs the result (`scripts/check-generated-bindings.sh`, issue #121). See
`sdk/src/generated/README.md` for the regeneration steps.
`sdk/src/index.ts` is the actual public surface (hand-written, ergonomic
wrapper) — consumers import from the package root, never from
`src/generated/` directly. The package publishes ESM and CommonJS entry
points with declarations for both; browser-aware bundlers use its ESM entry.

`ChannelAccountPool` (`sdk/src/channel-accounts.ts`) hands out exclusive use of
funded source accounts so concurrent submissions do not contend on one sequence
number; it does no network I/O itself. `scripts/load/` is the local-network
throughput harness built on it — local only, never public testnet (see
`docs/performance.md`).

Known contract ids per network come from the
repo-root `deployments.json` (written by `scripts/deploy`), bundled as
`src/deployments.generated.ts` and exposed as `knownContractId` /
`knownNetworkConfig`; unknown networks and mainnet throw.
`condition_ref` is an **opaque string/id** the contract does not interpret, bounded to 64 bytes at creation (error `ConditionRefTooLong = 7`; SDK constant `MAX_CONDITION_REF_LENGTH`) — it's the caller's job (e.g. `docforum-core`) to decide when release is warranted and call `release()`. `releaser` is the one address permitted
to call `release`/`refund` for that specific escrow, set once at
`create_escrow` time — see `docs/adr/0002` for why a per-escrow releaser
was chosen over a single contract-level admin. The one exception is the
timeout: once `refund_after` has passed, **anyone** may call `refund` for
that escrow, still only back to `payer` — see `docs/adr/0004` for why
that removes a permanent lock without adding a privileged role. The
contract enforces *who* can call release/refund, not *why* — keep it that
way. Baking healthcare-specific logic into the contract is exactly the
scope creep this repo exists to avoid (see README "why this repo exists,
honestly").

### Contract-account (passkey / smart-wallet) payers

`payer` is an `Address`, so a Soroban contract account (for example a
passkey-backed smart wallet) is a valid payer and the escrow contract needs no
change. what differs is authorization: a `C...` account cannot sign a
transaction envelope, so it authorizes the invocation with a signed **auth
entry** that its own `__check_auth` verifies (secp256r1/WebAuthn for a passkey
wallet).

The SDK's write path signs envelopes, so it covers `G...` payers only; it does
not build or accept auth entries for `C...` payers yet. The flow, the missing
two-step API and the test contract the follow-up needs are written up in
`docs/smart-wallet-auth-flow.md`. The SDK read path (`getEscrow`,
`getStatus`) needs no signer and works for any payer type today.

### Signer interface and browser wallets (issue #127)

`EscrowClient` methods accept either a local `Keypair` or a SEP-43 `Signer`
(`address` + `signTransaction`), so the same `createEscrow`/`release`/`refund`
surface works in Node and in a browser wallet. `sdk/src/signers/wallets-kit.ts`
ships `WalletsKitSigner`, which adapts Stellar Wallets Kit to that interface:

- It is exported on the `@docforum/escrow-sdk/signers/wallets-kit` subpath and
  has **no runtime import** of `@creit.tech/stellar-wallets-kit` (optional peer
  dependency, injected kit). Server imports of the package root therefore never
  pull wallet code; `sideEffects: false` keeps it tree-shakeable.
- A wallet on the wrong network throws `WalletNetworkMismatchError` **before**
  signing.
- A user rejection is a normal SEP-43 outcome (`error.code === -4`), not an
  unhandled throw.
- 12 offline tests in `sdk/tests/signers.test.ts` with a fake kit.

Issue #125 documentation fragment: add the Ledger signer entry point
`@docforum/escrow-sdk/signers/ledger` to the SDK documentation and describe
that it signs transaction envelopes and Soroban authorization preimages via an
injected Ledger Stellar app. The `@ledgerhq/hw-app-str` package and its
WebHID/Node HID transport are optional; disabled hash signing is reported and
software signing is never used as a fallback. See `docs/ledger-signer.md` for
the manual test checklist.

### React hooks (issue #126)

`packages/escrow-react` (`@docforum/escrow-react`) is framework glue only: no
UI components or styling. It depends on TanStack Query v5 as a peer and
requires `EscrowProvider` (client) inside the app's `QueryClientProvider`.

- `useEscrow(id)` polls `getEscrow` and stops at terminal statuses
  (`Released`/`Refunded`/`Cancelled`).
- `useEscrowActions(signer)` wraps creation/settlement, invalidates the
  matching query, and returns user rejection as `{ status: "rejected" }`.
- `useEscrowTimeline(escrow)` counts down to `refundAfter`. Documented caveat:
  `refund_after` is a ledger timestamp, so a local countdown is advisory;
  pass `ledgerTimeOffsetMs` to align it. The contract, not the countdown,
  authorizes a timeout refund.
- `useEscrowActions(signer)` also wraps `accept`, `cancel`, `topUp`,
  `contribute` and `claimRefund`; a client-side `EscrowPreconditionError`
  resolves as `{ status: "precondition", error }` (issues #337, #338).
- `usePooledEscrow(id)` reads `getEscrow` + `getPooled` and derives the
  funding phase (`open` / `funded` / `failed` / `released`), polling until the
  phase settles rather than until the status changes — a failed round stays
  `Funded` on-chain. `useContribution(id, address)` reads one contributor's
  record. `contribute` / `claimRefund` invalidate both queries (issue #338).
- `useEscrowEvents({ escrowId?, types?, cursor? })` owns a
  `client.subscribe` lifecycle, keeps a bounded event list, exposes the latest
  cursor, invalidates the escrow queries named in received events, and
  surfaces `EventCursorExpiredError` as state (issue #339).

### Telemetry (issue #129)

`EscrowClientConfig.instrumentation` / `onEvent` add optional tracing for the
`simulate`, `sign`, `submit` and `confirm` phases. `@opentelemetry/api` is an
optional peer dependency; with no tracer and no `onEvent` the helpers return
before reading a clock or allocating a span. Attributes are contract id,
function, escrow id, transaction hash and retry count. Account addresses are
never included unless `includeAddresses: true` (threat model T9). Tests in
`sdk/tests/instrumentation.test.ts` assert every phase is produced and the
disabled path does no timing work.

### Go client (issue #128)

`sdk-go/` is a separate Go module (`github.com/DocForum/docforum-escrow/sdk-go`)
with `CreateEscrow`, `GetStatus`, `GetEscrow`, `Release` and `Refund`, typed
errors matching the contract's codes, and `big.Int` for i128 amounts. It is an
additive client — the contract and TypeScript SDK are unchanged by it. Offline
unit tests run in CI; integration tests are opt-in and run against a local
quickstart deployment.

Beyond the original five calls it also wraps payee acceptance (`accept`,
`cancel`, `transfer_payee`), pooled escrows (`create_pooled_escrow`,
`contribute`, `claim_refund`, `get_pooled`, `get_contribution`) and the batch
entry points (`create_escrows`, `settle_many`), chunking at the contract's
`MAX_BATCH_SIZE` and `MAX_SETTLE_OPS` (issues #340, #341, #344). No contract
change was involved.

### GitHub Action

The reusable [`action/`](action) runs `create`, `release`, `refund`, `show`, and `status`
modes with the SDK, writes a job summary, defaults to Stellar testnet, masks the signer
secret, rejects mainnet configuration, and refuses fork-origin `pull_request`
events before reading secrets. The generated `action/dist/` bundle is not
committed; workflows must install `sdk/` and `action/` dependencies and build
the action before `uses: ./action`. See [the testnet example workflow](.github/workflows/escrow-action-testnet.yml).

## Storage TTL & Archival (issue #10, threat model T6)

To prevent contract instance data (`NextId`, executable reference, `AllowedTokens`)
and escrow entries (`EscrowData`) from archiving prematurely under Soroban's state
archival model, the contract manages entry lifetimes automatically:

- **Instance TTL**: Extended on every public contract call (`INSTANCE_TTL_THRESHOLD`
  = 120,960 ledgers / ~7 days, `INSTANCE_EXTEND_TO` = 518,400 ledgers / ~30 days).
  Active contracts and the `NextId` generator never archive.
- **Escrow entry TTL**: Extended at creation in `create_escrow*` to cover the
  longest expected escrow duration (`ESCROW_EXTEND_TO` = 3,110,400 ledgers / ~180 days;
  threshold = 518,400 ledgers / ~30 days). When an explicit `refund_after` deadline is
  configured, the extension dynamically scales to cover up to the deadline plus a
  30-day grace period, capped by the network maximum (~365 days / 6,312,000 ledgers).
- **Interim active writes**: `top_up`, `rotate_releaser`, and `accept` refresh the
  entry's TTL to the target duration whenever it falls below the 30-day threshold.
- **Settlement retention**: `release` and `refund` do not re-extend the escrow for the
  full 180 days (which would waste rent on inactive state holding no tokens). Instead,
  they guarantee a post-settlement audit window (`SETTLED_ESCROW_TTL_THRESHOLD` = 7 days,
  `SETTLED_ESCROW_EXTEND_TO` = 30 days) so indexers, payees, and payers can retrieve
  settlement status and receipts without an archival restoration.

### Versioned `EscrowData` layout (issue #37)

Every `DataKey::Escrow(id)` entry is stored as `StoredEscrow::V<n>(…)`
(`contracts/escrow/src/layout.rs`), so the layout version is part of the
stored value. All reads go through `read_escrow`, which accepts every known
version — plus the untagged `EscrowData` map written before issue #37, read
as V1 — and upgrades it in memory; it never writes, so read-only calls stay
read-only. Untagged maps come in two field sets: builds from issue #42
(attestation-based release) on wrote the full V1 set, earlier builds wrote it
without `attester`. The dispatch tells them apart by the `attester` key and
reads the older form with `attester: None` added in memory, which is how
those escrows always behaved. All writes go through `write_escrow`, which stores the latest
version (`ESCROW_LAYOUT_VERSION`), so an old entry is rewritten on its next
state change (`top_up`, `accept`, `rotate_releaser`, …). A settled non-pooled
escrow's record is removed (ADR 0013), so an old entry may also settle without
ever being rewritten. `StoredEscrow` is `export = false`: it is not part of the
contract spec or the SDK.

**Rule for adding (or removing, or retyping) an `EscrowData` field:**

1. Never change the field set of a version a released build has written.
   Freeze the current layout first: copy `EscrowData` into `EscrowDataV<n>`
   with identical field names and types (the Rust type name is not part of
   the encoding) and point `StoredEscrow::V<n>` — and, for V1, the
   untagged-legacy branch — at the frozen struct.
2. Change `EscrowData`, append `V<n+1>(EscrowData)` to `StoredEscrow`, and
   bump `ESCROW_LAYOUT_VERSION`.
3. Add a `V<n>` arm to `StoredEscrow::upgrade` that fills the new field with
   the value that reproduces the old behaviour exactly (usually `None` or
   `false`), so an upgraded entry settles exactly as it would have before.
4. Add a test in `contracts/escrow/tests/storage_layout.rs` that stores a
   `V<n>` entry directly and settles it by release **and** by refund.

Never remove, rename or reorder a `StoredEscrow` variant, and never reuse a
variant name. New per-escrow data that only some escrows need can still go
in its own appended `DataKey` instead (as pooled and vesting data do).

This sits under ADR 0005, not against it: the deployed WASM stays immutable
and a behaviour change still ships as a new contract id, so within one
deployment every entry is written by the same code. The version tag makes the
stored data self-describing, keeps an old layout readable if a future,
separately reviewed ADR ever adds an upgrade path, and turns "migration" into
a lazy per-entry rewrite under each escrow's own calls rather than the bulk
on-chain migration hook ADR 0005 rejects. Measured cost (local Soroban host,
release WASM, issue #37 PR): reading a tagged V1 entry costs about 8.0k more
CPU instructions than reading an untagged one (≈ 0.9 % of `get_escrow`), and
with the 955-byte larger WASM every call costs ≈ 1.4–3.9 % more CPU than on
`main`; memory moves by under 0.5 %. `tests/storage_layout.rs` guards the
dispatch on the native host.

## Hard rules
1. **No PHI, ever, anywhere in this repo.** Not in tests, not in example
   fixtures, not in comments. This repo should be safely public and
   understandable with zero healthcare context.
2. Contract logic changes require updated tests beside the affected
   contract (`contracts/escrow/tests/` or
   `contracts/releaser-account/tests/`) before merge — payment logic bugs
   are not "fix in a follow-up" territory.
3. SDK version bumps that change the public API are breaking changes —
   semver strictly, since `docforum-core` pins a version rather than
   tracking latest.
4. Testnet only until a security review has happened. Do not wire mainnet
   contract addresses into the SDK's defaults.

## Roadmap / status
See `ROADMAP.md` in this repo. Live testnet deployment record:
`docs/testnet-deployments.md`.
A failed outbound token transfer during release returns `Undeliverable` and preserves the funded record, allowing the releaser to retry or use the refund path.
