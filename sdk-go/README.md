# docforum-escrow Go SDK

Go client for the `docforum-escrow` Soroban contract. It wraps the contract's
create/read/settle surface with idiomatic Go types, typed contract errors, and
an explicit `Signer` abstraction.

> **Testnet/local only.** This SDK deliberately rejects the Stellar public
> network passphrase. Mainnet use is blocked until the security-review
> milestone in `ROADMAP.md` Phase E4 is complete. There is no PHI or
> domain-specific payload in this module — amounts and parties are generic.

- Module path: `github.com/DocForum/docforum-escrow/sdk-go`
- Package name: `escrow`
- Go: 1.25+ (required by `go-stellar-sdk` v0.7.3, as declared in `go.mod`)
- Contract dependency: `github.com/stellar/go-stellar-sdk` v0.7.3

## Install

```bash
go get github.com/DocForum/docforum-escrow/sdk-go@latest
```

Until the first `sdk-go/v*` tag is published, use `@main` (or a commit) and
`replace` if you consume the repository directly.

## Quickstart

```go
package main

import (
    "context"
    "errors"
    "fmt"
    "math/big"

    escrow "github.com/DocForum/docforum-escrow/sdk-go"
    "github.com/stellar/go-stellar-sdk/network"
)

func main() {
    ctx := context.Background()

    signer, err := escrow.NewKeypairSigner(
        "S...", // testnet/local secret key
        network.TestNetworkPassphrase,
    )
    if err != nil {
        panic(err)
    }

    client, err := escrow.New(escrow.Config{
        RPCURL:            "https://soroban-testnet.stellar.org",
        ContractID:        "C...", // deployed escrow contract
        NetworkPassphrase: network.TestNetworkPassphrase,
        Signer:            signer,
    })
    if err != nil {
        panic(err)
    }
    defer client.Close()

    amount := big.NewInt(10_000_000) // 1 XLM in stroops; i128 on-chain
    created, err := client.CreateEscrow(ctx, escrow.CreateEscrowParams{
        // Payer is optional and defaults to signer.Address(). If set, it must
        // be the signer: this client signs the payer authorization itself.
        Payer:        signer.Address(),
        Payee:        "G...",
        Token:        "C...", // SEP-41 token / native SAC
        Amount:       amount,
        ConditionRef: "invoice-42", // opaque, <= 64 bytes
        Releaser:     signer.Address(),
        // RefundAfter: &unixSeconds, // optional timeout refund deadline
        // NotifyPayee: true,         // requires payee auth; see limitations
    })
    if err != nil {
        panic(err)
    }
    fmt.Println("escrow", created.EscrowID, "tx", created.TxHash)

    status, err := client.GetStatus(ctx, created.EscrowID)
    if err != nil {
        panic(err)
    }
    fmt.Println("status:", status) // Funded | Released | Refunded

    stored, err := client.GetEscrow(ctx, created.EscrowID)
    if err != nil {
        panic(err)
    }
    fmt.Println("amount:", stored.Amount, "releasers:", stored.Releasers)

    // Release signs with the configured signer, which must be a releaser.
    if _, err := client.Release(ctx, created.EscrowID); err != nil {
        panic(err)
    }

    // Refund instead of release (only one of the two can succeed):
    // if _, err := client.Refund(ctx, created.EscrowID); err != nil { ... }
}
```

## Retry-safe creation

Set `UniqueRef: true` to use the contract's on-chain `(payer, condition_ref)`
uniqueness index. A retry after a timed-out or lost response cannot create a
second escrow: the duplicate attempt returns the typed
`ErrDuplicateConditionRef` error, and `GetUniqueEscrow` recovers the original
id. Keep `UniqueRef` false (the default) to retain the existing
`create_escrow` behavior.

```go
params := escrow.CreateEscrowParams{
    Payer:        signer.Address(),
    Payee:        payee,
    Token:        token,
    Amount:       big.NewInt(10_000_000),
    ConditionRef: "invoice-42",
    Releaser:     signer.Address(),
    UniqueRef:    true,
}

created, err := client.CreateEscrow(ctx, params)
if errors.Is(err, escrow.ErrDuplicateConditionRef) {
    // A previous attempt may have committed even though its response was lost.
    id, lookupErr := client.GetUniqueEscrow(ctx, signer.Address(), params.ConditionRef)
    if lookupErr != nil {
        return lookupErr
    }
    if id == nil {
        return fmt.Errorf("duplicate condition reference has no indexed escrow")
    }
    created.EscrowID = *id
} else if err != nil {
    return err
}
```

The uniqueness index is scoped to the payer and condition reference. Use the
same pair on every retry; changing either value represents a different create
request. This does not make non-unique `CreateEscrow` calls idempotent.

### Configuration defaults

| Field | Default |
|---|---|
| `RPCURL` | `https://soroban-testnet.stellar.org` |
| `NetworkPassphrase` | `Test SDF Network ; September 2015` |
| `HTTPClient` | `&http.Client{Timeout: 30s}` |
| `PollTimeout` | `60s` |
| `PollInterval` | `500ms` |
| `Signer` | none (constructor succeeds; RPC calls return `ErrSignerRequired`) |
| `ContractVersionCheck` | `ContractVersionCheckOff` |

`New` rejects the public-network passphrase with `ErrNetworkMismatch`.
`client.CheckNetwork(ctx)` additionally checks the RPC server's passphrase
against the configured one. Local quickstart networks use
`Standalone Network ; February 2017` and `http://localhost:8000/rpc`.

## Public API

```go
type Signer interface {
    Address() string
    SignTransaction(ctx context.Context, envelopeXDR string) (string, error)
}
func NewKeypairSigner(secret, networkPassphrase string) (*KeypairSigner, error)
func NewKeypairSignerFromKeypair(kp *keypair.Full, networkPassphrase string) *KeypairSigner

func New(Config) (*Client, error)
func (*Client) CheckNetwork(ctx context.Context) error
func (*Client) ContractID() string

func (*Client) CreateEscrow(ctx context.Context, CreateEscrowParams) (CreateEscrowResult, error) // UniqueRef opts into idempotency
func (*Client) CreateEscrowWithReleasers(ctx context.Context, CreateEscrowWithReleasersParams) (CreateEscrowResult, error)
func (*Client) CreateEscrowWithReleaseTime(ctx context.Context, CreateEscrowWithReleaseTimeParams) (CreateEscrowResult, error)
func (*Client) CreateEscrowWithAcceptance(ctx context.Context, CreateEscrowWithAcceptanceParams) (CreateEscrowResult, error)
func (*Client) Accept(ctx context.Context, escrowID uint64, payee Signer) (TxResult, error)
func (*Client) Cancel(ctx context.Context, escrowID uint64, payer Signer) (TxResult, error)
func (*Client) TransferPayee(ctx context.Context, escrowID uint64, currentPayee Signer, newPayee string) (TxResult, error)
func (*Client) ExtendRefundAfter(ctx context.Context, escrowID, newDeadline uint64, payer, releaser Signer) (TxResult, error)
func (*Client) RotateReleaser(ctx context.Context, escrowID uint64, newReleaser string, releaser, payer Signer) (TxResult, error)
func (*Client) GetStatus(ctx context.Context, escrowID uint64) (EscrowStatus, error)
func (*Client) GetEscrow(ctx context.Context, escrowID uint64) (Escrow, error)
func (*Client) GetUniqueEscrow(ctx context.Context, payer, conditionRef string) (*uint64, error)
func (*Client) GetEscrows(ctx context.Context, ids []uint64) (map[uint64]*Escrow, error)
func (*Client) NextEscrowID(ctx context.Context) (uint64, error)
func (*Client) GetAllowedTokens(ctx context.Context) ([]string, error)
func (*Client) Release(ctx context.Context, escrowID uint64) (TxResult, error)
func (*Client) Refund(ctx context.Context, escrowID uint64) (TxResult, error)
func (*Client) TopUp(ctx context.Context, escrowID uint64, amount *big.Int) (TxResult, error)
func (*Client) ReleaseWithApprovals(ctx context.Context, escrowID uint64, approvers []Signer) (TxResult, error)
func (*Client) RefundWithApprovals(ctx context.Context, escrowID uint64, approvers []Signer) (TxResult, error)

// Contract state reads
func (*Client) Version(ctx context.Context) (string, error)
func (*Client) IsPaused(ctx context.Context) (bool, error)
func (*Client) GetPauseAdmin(ctx context.Context) (*string, error)
func (*Client) Solvency(ctx context.Context, token string) (SolvencyReport, error)
func (*Client) VerifyContractVersion(ctx context.Context) error

// Relayed settlement (releaser signs auth only; another account pays the fee)
func (*Client) AuthorizeRelease(ctx context.Context, escrowID uint64, relayer string) (RelayedAuthorization, error)
func (*Client) AuthorizeRefund(ctx context.Context, escrowID uint64, relayer string) (RelayedAuthorization, error)
func (*Client) SubmitRelayed(ctx context.Context, settlement SettlementMethod, authorization RelayedAuthorization, relayer Signer) (TxResult, error)
func (*Client) CreatePooledEscrow(ctx context.Context, CreatePooledEscrowParams) (CreateEscrowResult, error)
func (*Client) CreatePooledQuorumEscrow(ctx context.Context, CreatePooledQuorumEscrowParams) (CreateEscrowResult, error)
func (*Client) Contribute(ctx context.Context, escrowID uint64, payer Signer, amount *big.Int) (TxResult, error)
func (*Client) ClaimRefund(ctx context.Context, escrowID uint64, contributor Signer) (TxResult, error)
func (*Client) CloseFailedRound(ctx context.Context, escrowID uint64) (TxResult, error)
func (*Client) GetPooled(ctx context.Context, escrowID uint64) (PooledData, error)
func (*Client) GetContribution(ctx context.Context, escrowID uint64, contributor string) (*Contribution, error)
func (*Client) CreateEscrows(ctx context.Context, CreateEscrowsParams) (CreateEscrowsResult, error)
func (*Client) SettleMany(ctx context.Context, ops []SettleOp) (SettleManyResult, error)

// Streamed (linearly vesting) escrows
func (*Client) CreateStreamedEscrow(ctx context.Context, CreateStreamedEscrowParams) (CreateEscrowResult, error)
func (*Client) GetVesting(ctx context.Context, escrowID uint64) (VestingInfo, error)
func (*Client) Withdraw(ctx context.Context, escrowID uint64, payee Signer) (WithdrawResult, error)
func (VestingSchedule) Validate() error

// Recurring schedules (ADR 0015)
func (*Client) CreateSchedule(ctx context.Context, CreateScheduleParams) (CreateScheduleResult, error)
func (*Client) FundNext(ctx context.Context, scheduleID uint64) (CreateEscrowResult, error)
func (*Client) CancelSchedule(ctx context.Context, scheduleID uint64) (TxResult, error)
func (*Client) GetSchedule(ctx context.Context, scheduleID uint64) (*RecurringSchedule, error)
func (*Client) ApproveScheduleAllowance(ctx context.Context, token string, amount *big.Int, liveUntilLedger uint32) (TxResult, error)
func IsScheduleTerminal(err error) bool

const (
    MaxBatchSize  = 16 // contract MAX_BATCH_SIZE  (contracts/escrow/src/constants.rs)
    MaxSettleOps  = 12 // contract MAX_SETTLE_OPS  (contracts/escrow/src/constants.rs)
    MaxGetEscrows = 24 // contract MAX_GET_ESCROWS (contracts/escrow/src/constants.rs)
)
```

`EscrowStatus` is a typed enum: `EscrowStatusFunded` (0),
`EscrowStatusReleased` (1), `EscrowStatusRefunded` (2),
`EscrowStatusCancelled` (3), with `String()` and `IsValid()`.

`Escrow.Amount` is a `*big.Int` because the contract stores an `i128`. The same
is true for every amount parameter, including `TopUp` and create calls. Do not
convert these to `int64`: testnet balances fit, but the contract type does not,
and an i128 can exceed `int64` by design.

`Escrow` exposes the current contract's full record: `Payer`, `Payee`, `Token`,
`Amount`, `ConditionRef`, `Releasers`, `Threshold`, `RefundAfter`,
`NotifyPayee`, `Status`, plus `RequiresAcceptance`, `AcceptedAt`, `Payees`
(`[]PayeeShare`), and `Attester` (`[]byte`, 32 bytes or `nil`) when the
deployment has those fields. `Payees` and `Attester` are only decoded by
`GetEscrow`; event snapshots returned by `GetEvents` do not carry them.

## Payee acceptance, cancel and payee transfer

An escrow created with `RequiresAcceptance: true` (`create_escrow_with_acceptance`)
sits behind a payee-acceptance gate: `release` fails `ErrAcceptanceRequired`
until the payee accepts, and the payer may take the funds back while the payee
has not accepted.

```go
created, err := client.CreateEscrowWithAcceptance(ctx, escrow.CreateEscrowWithAcceptanceParams{
    Payer:              payer.Address(),
    Payee:              payeeAddress,
    Token:              token,
    Amount:             big.NewInt(10_000_000),
    ConditionRef:       "invoice-42",
    Releaser:           payer.Address(),
    RequiresAcceptance: true,
})

// The payee authorizes accept; the payer can no longer cancel afterwards.
_, err = client.Accept(ctx, created.EscrowID, payeeSigner)

// Or, before the payee accepts: the payer cancels and the funds go back to
// the stored refund destination (status EscrowStatusCancelled).
_, err = client.Cancel(ctx, created.EscrowID, payer)
```

`Accept` and `Cancel` race on one ledger state: whichever lands first wins, and
the loser fails — `ErrAlreadyAccepted` if the payee accepted first, or
`ErrNotFunded` if the payer's cancel settled the escrow first. A settled id
keeps its status entry (ADR 0013), so state-changing entry points answer
`ErrNotFunded` for it; only an id that never existed is `ErrNotFound`. A funded
escrow can still be reassigned by its current payee before it settles — a
wallet rotation, not key-loss recovery:

```go
_, err = client.TransferPayee(ctx, escrowID, currentPayeeSigner, newPayeeAddress)
```

`newPayee` may not be the payer or the contract itself (`ErrInvalidNewPayee`),
and a `notify_payee` escrow has that flag cleared by the transfer so the new
payee does not need the callback hook.

## Two-party amendments (`ExtendRefundAfter` and `RotateReleaser`)

Two-party amendments require both the payer and the single releaser to authorize
the same invocation. When the same address holds both roles, only one signature
is needed (issue #287). Passing `nil` for either signer uses `Config.Signer`;
any signer other than `Config.Signer` signs its own Soroban auth entry locally
and must be a `*KeypairSigner`.

```go
// Move an active refund deadline strictly later (ErrInvalidRefundExtension otherwise).
_, err = client.ExtendRefundAfter(ctx, escrowID, laterDeadline, payerSigner, releaserSigner)

// Replace the single releaser (cannot be the current releaser, payee, or contract;
// ErrInvalidReleaser on contract rejection).
_, err = client.RotateReleaser(ctx, escrowID, newReleaserAddress, releaserSigner, payerSigner)
```

## Streamed (vesting) escrows

`CreateStreamedEscrow` locks a fixed total that vests linearly between
`Schedule.Start` and `Schedule.End` (unix seconds, ADR 0012). An optional
`Schedule.Cliff` inside `[Start, End]` holds everything back until it passes.
The payee pulls what has vested with `Withdraw`; the releaser can still
`Refund` what is left.

```go
cliff := uint64(time.Now().Add(24 * time.Hour).Unix())
created, err := client.CreateStreamedEscrow(ctx, escrow.CreateStreamedEscrowParams{
    Payer:        payer.Address(),
    Payee:        payeeAddress,
    Token:        token,
    Amount:       big.NewInt(1_200_000_000),
    ConditionRef: "salary-2026",
    Releaser:     payer.Address(),
    Schedule: escrow.VestingSchedule{
        Start: uint64(time.Now().Unix()),
        End:   uint64(time.Now().Add(30 * 24 * time.Hour).Unix()),
        Cliff: &cliff, // nil for no cliff
    },
})

// What is claimable right now (evaluated at the ledger time of the read).
info, err := client.GetVesting(ctx, created.EscrowID)
fmt.Println(info.VestedAmount, info.WithdrawnAmount, info.ClaimableAmount)

// The payee withdraws it. Pass nil to use Config.Signer as the payee.
res, err := client.Withdraw(ctx, created.EscrowID, payeeSigner)
fmt.Println(res.Amount, res.TxHash)
```

All amounts are `*big.Int` (the contract stores `i128`); never convert them
through `int64`. The schedule is validated before any network call with the
contract's rule (`Start < End`, cliff within `[Start, End]`), and a rejection
is `errors.Is`-able to both `ErrInvalidVestingSchedule` and
`ErrInvalidArgument`. `Withdraw` fails with `ErrNothingToWithdraw` while
nothing is claimable (before the start or cliff, or right after a
withdrawal), `ErrUnauthorized` for anyone but the stored payee, `ErrNotStreamed`
on an ordinary escrow and `ErrNotFunded` once the stream has settled.
`GetVesting` keeps working on a settled stream, with a zero
`ClaimableAmount`. A stream cannot be topped up (`ErrStreamTopUpUnsupported`).

`Refund` on a stream pays the payee whatever has vested since their last
withdrawal and returns the rest to the payer. Soroban simulates against the
latest closed ledger, so a refund sent in the same ledger as a withdrawal
simulates a zero payee payout and can fail once a later ledger has vested more;
retry it after the next ledger closes.

## Recurring schedules

Recurring schedules (`create_schedule`, `fund_next`, `cancel_schedule`,
`get_schedule`, ADR 0015) let a payer record terms once and grant a SEP-41
token allowance to the escrow contract. Any keeper can then call `FundNext`
whenever a period is due — `FundNext` needs only a fee payer (`Config.Signer`),
never the schedule's payer.

### Payer setup (create + allowance)

```go
periodAmount := big.NewInt(10_000_000) // 1 XLM per period
refundWindow := uint64(86_400)         // 24h relative refund window per period
created, err := payerClient.CreateSchedule(ctx, escrow.CreateScheduleParams{
    Payer:              payer.Address(),
    Payee:              payeeAddress,
    Token:              tokenID,
    Amount:             periodAmount,
    ConditionRef:       "retainer-2026",
    Releaser:           payer.Address(),
    RefundAfterSeconds: &refundWindow, // nil for no timeout refund
    PeriodSeconds:      2_592_000,     // 30 days
    TotalPeriods:       12,
    FirstDue:           uint64(time.Now().Unix()),
})

// Grant the escrow contract a SEP-41 allowance covering all remaining periods
// (total_periods * period_amount). SEP-41 approve replaces any prior allowance
// and is shared across every schedule this payer has on this escrow contract
// for the same token.
totalAllowance := new(big.Int).Mul(periodAmount, big.NewInt(12))
_, err = payerClient.ApproveScheduleAllowance(ctx, tokenID, totalAllowance, liveUntilLedger)

// The payer can stop future periods at any time without affecting escrows
// already created:
// _, err = payerClient.CancelSchedule(ctx, created.ScheduleID)
```

### Minimal keeper loop

`FundNext` returns typed errors so a keeper can distinguish "wait"
(`ErrScheduleTooEarly`) from "stop" (`ErrScheduleComplete`,
`ErrScheduleCancelled`, or `escrow.IsScheduleTerminal(err)`):

```go
func runKeeper(ctx context.Context, keeperClient *escrow.Client, scheduleID uint64) error {
    for {
        res, err := keeperClient.FundNext(ctx, scheduleID)
        if err == nil {
            fmt.Printf("funded period escrow %d (tx %s)\n", res.EscrowID, res.TxHash)
            continue
        }
        if escrow.IsScheduleTerminal(err) {
            // ErrScheduleComplete or ErrScheduleCancelled: nothing more to fund.
            return nil
        }
        if errors.Is(err, escrow.ErrScheduleTooEarly) {
            // Next period is not due yet; back off and poll again later.
            wait := 30 * time.Second
            if sched, readErr := keeperClient.GetSchedule(ctx, scheduleID); readErr == nil {
                if d := time.Until(time.Unix(int64(sched.NextDue), 0)); d > 0 {
                    wait = d
                }
            }
            select {
            case <-ctx.Done():
                return ctx.Err()
            case <-time.After(wait):
                continue
            }
        }
        // Transient RPC/network error or ErrAllowanceExhausted: log and retry with backoff.
        select {
        case <-ctx.Done():
            return ctx.Err()
        case <-time.After(10 * time.Second):
        }
    }
}
```

## Pooled escrows

A pooled escrow funds one agreement from many payers (`create_pooled_escrow`,
issue #113, `docs/adr/0011`). Nothing is funded at creation; contributors add
funds until the target is reached, and a round that misses its deadline is
refunded per contributor, pull-based.

```go
deadline := uint64(time.Now().Unix()) + 3600
releaseDeadline := deadline + 7200
created, err := client.CreatePooledEscrow(ctx, escrow.CreatePooledEscrowParams{
    Creator:         creator.Address(),
    Payee:           payee,
    Token:           token,
    FundingTarget:   big.NewInt(100_000_000),
    ConditionRef:    "group-order-42",
    Releaser:        creator.Address(),
    FundingDeadline: deadline,
    // Optional: routes to create_pooled_release_deadline (#288). If unset, calls
    // create_pooled_escrow for backward compatibility with older deployments.
    ReleaseDeadline: &releaseDeadline,
})

// Anyone may contribute before the deadline, up to the target only.
_, err = client.Contribute(ctx, created.EscrowID, aliceSigner, big.NewInt(40_000_000))
_, err = client.Contribute(ctx, created.EscrowID, bobSigner, big.NewInt(50_000_000))

// Fully funded: the releaser releases the pooled total.
_, err = client.Release(ctx, created.EscrowID)

// Or the deadline passes below the target: every contributor pulls their own
// record back, once, in any order.
pooled, err := client.GetPooled(ctx, created.EscrowID) // { FundingTarget, FundingDeadline, ReleaseDeadline (nil if unset) }
_, err = client.ClaimRefund(ctx, created.EscrowID, aliceSigner)
_, err = client.ClaimRefund(ctx, created.EscrowID, bobSigner)

// An empty failed round (zero contributions) can be closed permissionlessly
// once the funding deadline has passed (close_failed_round, #289):
_, err = client.CloseFailedRound(ctx, created.EscrowID)

// For M-of-N pooled settlement (create_pooled_quorum_escrow, #290), pass
// Releasers and Threshold, then settle with ReleaseWithApprovals:
quorumPool, err := client.CreatePooledQuorumEscrow(ctx, escrow.CreatePooledQuorumEscrowParams{
    Creator:         creator.Address(),
    Payee:           payee,
    Token:           token,
    FundingTarget:   big.NewInt(100_000_000),
    ConditionRef:    "quorum-pool-42",
    Releasers:       []string{releaser1, releaser2},
    Threshold:       2,
    FundingDeadline: deadline,
})
```

`GetContribution` returns one contributor's `*Contribution` record and is `nil`
when the address never contributed (the contract's `Option<Contribution>`), so
`nil` and a zero contribution stay distinguishable. `GetPooled` fails
`ErrNotPooled` on a non-pooled or unknown id. A failed round still reports
`EscrowStatusFunded` from `GetStatus` — status describes settlement, not funding
— so classify it with `GetEscrow().Amount` plus the deadline (see
`docs/adr/0011`).

## Bulk reads, next id and token allowlist

Three read-only helpers avoid one-simulation-per-escrow loops and expose
contract-wide state without submitting transactions:

- `GetEscrows(ctx, ids)` wraps `get_escrows(ids)` (contract cap
  `MaxGetEscrows = 24`, mirroring `MAX_GET_ESCROWS` in
  `contracts/escrow/src/constants.rs`). Duplicate ids are deduplicated before
  chunking, larger inputs are split into 24-id chunks executed with bounded
  concurrency, and an empty input returns an empty map without a network call.
  Every requested id appears as a key in the returned map; unknown ids and
  settled ids whose full records were reclaimed (`docs/adr/0013`) both map to
  `nil`. Call `GetStatus(ctx, id)` to distinguish an unknown id (`ErrNotFound`)
  from a settled one (`EscrowStatusReleased`, `EscrowStatusRefunded`, or
  `EscrowStatusCancelled`).
- `NextEscrowID(ctx)` wraps `next_escrow_id()`, returning the next id a
  creation entry point will assign (`0` on an untouched contract).
- `GetAllowedTokens(ctx)` wraps `get_allowed_tokens()`, returning the immutable
  deploy-time token allowlist. An empty slice means any token is accepted.

```go
tokens, err := client.GetAllowedTokens(ctx) // empty slice => any token allowed
nextID, err := client.NextEscrowID(ctx)

escrows, err := client.GetEscrows(ctx, []uint64{0, 1, 2, 999})
for id, rec := range escrows {
    if rec == nil {
        // Unknown or settled/reclaimed: check GetStatus(ctx, id) to tell apart.
        continue
    }
    fmt.Println(id, rec.Amount, rec.Status)
}
```

## Batch creation and settlement

`CreateEscrows` maps to the contract's atomic `create_escrows` and `SettleMany`
to its best-effort `settle_many` (issue #344, `docs/adr/0012`). Both chunk their
input to the contract's measured limits, which are exported as `MaxBatchSize`
(16) and `MaxSettleOps` (12).

```go
created, err := client.CreateEscrows(ctx, escrow.CreateEscrowsParams{
    Payer: payer.Address(),
    Items: []escrow.CreateItem{
        {Payee: alice, Token: token, Amount: big.NewInt(1_000_000), ConditionRef: "t1", Releaser: payer.Address()},
        {Payee: bob, Token: token, Amount: big.NewInt(2_000_000), ConditionRef: "t2", Releaser: payer.Address()},
    },
})
created.EscrowIDs // input order, across chunks; created.TxHashes has one hash per chunk

settled, err := client.SettleMany(ctx, []escrow.SettleOp{
    {EscrowID: created.EscrowIDs[0], Action: escrow.SettleRelease},
    {EscrowID: created.EscrowIDs[1], Action: escrow.SettleRefund},
})
for _, result := range settled.Results { // one entry per op, input order
    if !result.OK() {
        fmt.Println(result.EscrowID, result.Err) // a *ContractError; the escrow was untouched
    }
}
```

Both batch forms are atomic per transaction but not across chunks. If a later
chunk fails, the returned result holds only the chunks that committed (ids or
per-op results plus their transaction hashes) and the error is that chunk's
failure. `CreateEscrows` validates every item up front so a bad item never
leaves earlier chunks committed. A per-op rejection inside `settle_many` is
reported in `Results`, never as the function's error; the error case is the
transaction-level failure that reverts a whole chunk, such as a failing
`notify_payee` callback (`ErrCallbackFailed`).

## Error handling

Contract errors are `*ContractError` values with the contract's numeric code
and name. Every code the contract defines has a sentinel:

```go
if errors.Is(err, escrow.ErrNotFound) { /* code 1 */ }
if errors.Is(err, escrow.ErrUnauthorized) { /* code 3 */ }
if errors.Is(err, escrow.ErrNotFunded) { /* code 4 */ }
if errors.Is(err, escrow.ErrThresholdNotMet) { /* code 15 */ }

var contractErr *escrow.ContractError
if errors.As(err, &contractErr) {
    fmt.Println(contractErr.Code, contractErr.Name)
}
```

Every code the contract defines has a name and a sentinel, including the ones
the lifecycle, pooled and batch paths can return:

| Code | Name | Code | Name |
|---:|---|---:|---|
| 1 | `NotFound` | 30 | `RefundNotOpen` |
| 2 | `InvalidAmount` | 31 | `AlreadyRefunded` |
| 3 | `Unauthorized` | 32 | `NoContribution` |
| 4 | `NotFunded` | 33 | `NotSupportedForPooled` |
| 5 | `InvalidRefundAfter` | 34 | `InvalidFundingDeadline` |
| 6 | `BalanceMismatch` | 35 | `InvalidFee` |
| 7 | `ConditionRefTooLong` | 36 | `Undeliverable` |
| 8 | `DisallowedToken` | 37 | `InvalidNewPayee` |
| 9 | `CallbackFailed` | 38 | `Paused` |
| 12 | `Overflow` | 39 | `AlreadyPaused` |
| 13 | `InvalidThreshold` | 40 | `NotPaused` |
| 14 | `TooManyReleasers` | 41 | `InvalidPayeeList` |
| 15 | `ThresholdNotMet` | 42 | `TooManyPayees` |
| 16 | `DuplicateApprover` | 43 | `DuplicatePayee` |
| 17 | `DuplicateReleaser` | 44 | `InvalidBasisPoints` |
| 18 | `AcceptanceRequired` | 45 | `SplitAmountOverflow` |
| 19 | `AcceptanceNotConfigured` | 46 | `InvalidRefundExtension` |
| 20 | `AlreadyAccepted` | 47 | `PoolInsufficient` |
| 21 | `InvalidRefundTo` | 48 | `NotStreamed` |
| 22 | `InvalidReleaseNotBefore` | 49 | `InvalidVestingSchedule` |
| 23 | `ReleaseTooEarly` | 50 | `NothingToWithdraw` |
| 24 | `InvalidReleaser` | 51 | `StreamTopUpUnsupported` |
| 25 | `BatchTooLarge` | 52 | `InvalidSettlementAmount` |
| 26 | `NotPooled` | 53 | `SettlementNotSupported` |
| 27 | `FundingDeadlinePassed` | 54 | `AttesterNotConfigured` |
| 28 | `FundingTargetReached` | 55–59 | `ScheduleTooEarly`…`InvalidSchedule` |
| 29 | `FundingIncomplete` | 60 | `DuplicateConditionRef` |
| | | 61 | `InvalidReleaseDeadline` |

Codes 10 and 11 are not defined by the contract. Unknown/newer codes are kept
as `ContractError{Code: n, Name: "UnknownContractError"}`. Contract error
values can also arrive per operation — `SettleMany` turns a rejected op into a
`*ContractError` in `Results`, so `errors.Is(result.Err, escrow.ErrNotFunded)`
works there too.

Contract codes are recovered from both simulation errors
(`HostError: Error(Contract, #n)`) and failed transaction result/meta
diagnostic events. Non-contract failures use sentinels such as
`ErrInvalidArgument`, `ErrSimulationFailed`, `ErrTransactionFailed`,
`ErrWalletRejected`, `ErrTimeout`, `ErrUnsupportedAuthorization`,
`ErrSignerRequired`, and `ErrNetworkMismatch`.

## Signing and authorization

`KeypairSigner` is the built-in implementation. A custom `Signer` can wrap a
wallet: it receives a base64 transaction envelope and returns a signed
envelope. Single-signer calls rewrite the signer's own Soroban auth entry to
source-account credentials, so the envelope signature is sufficient.

`ReleaseWithApprovals` / `RefundWithApprovals` take a `[]Signer`. The first
signer pays the fee; additional approvers must be `*KeypairSigner` because their
Soroban auth entries are signed locally. Passing the same address twice is
rejected client-side.

The lifecycle, pooled and batch methods that a party other than the client also
signs — `Accept`, `Cancel`, `TransferPayee`, `Contribute`, `ClaimRefund` — take
that party's `Signer` per call, so a back office can hold the payer's fee
account and the payee's or a contributor's key side by side. Passing `nil` uses
`Config.Signer`. When the acting party *is* `Config.Signer` it is the
transaction source and authorizes with its envelope signature (any `Signer`
works). When it differs, `Config.Signer` stays the source and pays the fee while
the acting party signs its own Soroban auth entry, which requires a
`*KeypairSigner` — the same rule as the approval paths — and otherwise returns
`ErrUnsupportedAuthorization`.

`NotifyPayee: true` requires the payee to authorize creation. With a single
configured signer this only works when the payee is that signer; otherwise the
client returns `ErrUnsupportedAuthorization` instead of submitting a
transaction that cannot succeed.

## Transaction flow

Every state-changing call performs the full Soroban flow explicitly:

1. `LoadAccount` for the signer's sequence number.
2. Build `txnbuild.InvokeHostFunction` and simulate with `SimulateTransaction`.
3. Decode `SorobanTransactionData`, apply the resource fee and footprint, and
   carry over the simulation's auth entries.
4. Sign the transaction envelope with the configured `Signer`.
5. `SendTransaction`, then poll with `PollTransactionWithOptions` up to
   `PollTimeout`.
6. Decode the return value from transaction meta (`get_status`/`get_escrow` use
   simulation return values directly).

If simulation reports a contract error, it is returned as `*ContractError`
before any fee is spent.

## Tests

### Offline unit tests

```bash
cd sdk-go
gofmt -l .
go vet ./...
go run honnef.co/go/tools/cmd/staticcheck@v0.7.0 ./...
go test -race -count=1 ./...
```

These are fully offline and cover ScVal encoding/decoding (addresses, i128,
u64, strings, bools, options, vecs, maps), EscrowData decoding from a
hand-built ScVal map, i128 boundary cases (0, ±1, ±2^64, min/max int128,
out-of-range), transaction-envelope signing, argument validation, and error
code mapping. `client_test.go` also pins the argument XDR of every new entry
point against the contract's parameter order — the acceptance gate, `accept` /
`cancel` / `transfer_payee`, the pooled create / contribute / claim path,
`create_escrows`' `CreateItem` maps, and `settle_many`'s `(u64, SettleAction)`
tuples — and `scval_test.go` decodes `PooledData`, `Contribution` (Some and
None), and `Vec<Result<(), Error>>` with mixed `Ok`/`Err` entries in input
order. `go test ./...` does not touch the network.

### Integration tests

`integration_test.go` is behind the `integration` build tag and is skipped
unless `ESCROW_INTEGRATION=1`. It covers:

- create → `get_status` → `get_escrow` → `release`
- create → `refund`
- create → `top_up` → `release_with_approvals` / `refund_with_approvals`
- acceptance escrow → release rejected (`ErrAcceptanceRequired`) → payee
  `accept` with a signer that is not `Config.Signer` → release; a second accept
  is `ErrAlreadyAccepted`
- acceptance escrow → `cancel` before acceptance → `EscrowStatusCancelled`, the
  record reclaimed (`ErrNotFound`)
- pooled escrow → two `contribute`s → claim rejected before the deadline →
  deadline passes below the target → two `claim_refund`s (one per contributor)
  → `EscrowStatusRefunded`, both records marked refunded, a second claim is
  `ErrAlreadyRefunded`
- pooled escrow with `ReleaseDeadline` → `GetPooled().ReleaseDeadline` decoded
  → invalid release deadline rejected (`ErrInvalidReleaseDeadline`) → empty
  failed round closed with `CloseFailedRound` → `EscrowStatusRefunded`
- pooled quorum escrow (`CreatePooledQuorumEscrow`, 2-of-2) → full contribution
  → `ReleaseWithApprovals` → `EscrowStatusReleased`
- `create_escrows` of two items → `settle_many` with two releases and one
  duplicate op (`ErrNotFunded` in `Results`, in input order)
- recurring schedule → `ApproveScheduleAllowance` → `FundNext` from a separate
  keeper account for two periods, asserting `ErrScheduleTooEarly` between
  periods and `ErrScheduleComplete` after the last, plus `CancelSchedule` →
  `ErrScheduleCancelled`
- unknown id → `ErrNotFound` (contract code 1)

The two-party cases need `STELLAR_CONTRIBUTOR_SECRET_KEY` and skip without it,
so a green run never silently dropped the different-signer path.

Run against testnet or a local quickstart network:

```bash
cd sdk-go
ESCROW_INTEGRATION=1 \
ESCROW_CONTRACT_ID=C... \
ESCROW_TOKEN_ID=C... \
STELLAR_RPC_URL=https://soroban-testnet.stellar.org \
STELLAR_NETWORK_PASSPHRASE="Test SDF Network ; September 2015" \
STELLAR_SECRET_KEY=S... \
STELLAR_CONTRIBUTOR_SECRET_KEY=S... \
go test -tags=integration -v ./...
```

| Variable | Meaning |
|---|---|
| `ESCROW_INTEGRATION` | must be `1`; otherwise tests skip |
| `ESCROW_CONTRACT_ID` | deployed escrow contract |
| `ESCROW_TOKEN_ID` | SEP-41 token (native SAC is fine) |
| `STELLAR_RPC_URL` | RPC endpoint (quickstart: `http://localhost:8000/rpc`) |
| `STELLAR_NETWORK_PASSPHRASE` | testnet or `Standalone Network ; February 2017` |
| `STELLAR_SECRET_KEY` | secret key used as payer, releaser, and fee source |
| `STELLAR_CONTRIBUTOR_SECRET_KEY` | second funded account: the payee in the acceptance case and one contributor in the pooled case |

The integration tests spend real testnet/local funds (trivially), and the secret
key is read from the environment only. Never commit it.

## CI

`.github/workflows/sdk-go.yml` has two jobs:

- **unit** — `gofmt` check, `go vet ./...`, a pinned `staticcheck`,
  `go test -race -count=1 ./...` (the race detector needs cgo); no services, no
  network, always expected to be green.
- **integration** — starts `stellar/quickstart:latest` as a service on local
  mode (RPC at `http://localhost:8000/rpc`), builds the contract WASM with Rust,
  installs the Stellar CLI version pinned in `scripts/stellar-cli-version`,
  deploys a native asset SAC plus the escrow contract, generates and funds the
  deployer *and* a `contributor` identity, and exports the variables above
  before running `go test -tags=integration`.

The integration job is intentionally additive: it is the environment-dependent
job. If quickstart's service-container startup, friendbot funding, or contract
deployment is unavailable in a given runner image, the unit job remains the
authoritative offline gate and the integration job's log identifies which setup
step failed. The full flow (quickstart + WASM build + deploy + integration
tests) has been run locally against Stellar CLI v28.1.0; CI runner behavior can
still differ, so treat the integration job's log as the source of truth there.

## Versioning

See [`VERSIONING.md`](./VERSIONING.md). In short: the module is `v0.x` while
the contract is testnet-only, breaking Go API changes bump the minor version,
and releases are tagged `sdk-go/vX.Y.Z` (the prefix is required for a Go module
in a subdirectory).
