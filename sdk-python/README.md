# docforum-escrow Python SDK

Python client for the `docforum-escrow` Soroban contract. It mirrors the
TypeScript SDK's core surface (`create_escrow`, `get_status`, `get_escrow`,
`release`, `refund`) with typed contract errors and plain `int` i128 amounts,
on top of the Stellar Python SDK (`stellar-sdk`).

> **Testnet/local only.** The client refuses the Stellar public network
> passphrase. Mainnet use is blocked until the security review in `ROADMAP.md`
> Phase E4 is complete. There is no PHI or domain-specific payload anywhere in
> this package: amounts and parties are generic, and `condition_ref` is an
> opaque id that is public on-chain forever.

- Distribution name: `docforum-escrow` (not on PyPI yet, see [Publishing](#publishing))
- Import name: `docforum_escrow`
- Python: 3.10+
- Depends on: `stellar-sdk >=17,<18`

## Install

From a checkout, until the first release:

```bash
pip install ./sdk-python
```

## Quickstart

```python
from stellar_sdk import Keypair
from docforum_escrow import EscrowClient, EscrowStatus, NotFundedError

client = EscrowClient(
    "C...",                                  # deployed escrow contract
    signer=Keypair.from_secret("S..."),      # testnet/local secret key
    # rpc_url defaults to https://soroban-testnet.stellar.org
    # network_passphrase defaults to "Test SDF Network ; September 2015"
)
client.check_network()                       # RPC serves the network you configured

created = client.create_escrow(
    payee="G...",
    token="C...",              # SEP-41 token or native SAC
    amount=10_000_000,         # smallest unit; i128 on-chain, so a plain int
    condition_ref="order-42",  # opaque, <= 64 bytes, public forever
    # releaser=... defaults to the signer
    # refund_after=unix_seconds  optional timeout refund deadline
    # refund_to=..., fee_recipient=..., fee_bps=...  optional
)
print(created.escrow_id, created.tx_hash)

assert client.get_status(created.escrow_id) is EscrowStatus.FUNDED
stored = client.get_escrow(created.escrow_id)
print(stored.amount, stored.releasers, stored.threshold)

client.release(created.escrow_id)            # signer must be a releaser

try:
    client.refund(created.escrow_id)         # only one of release/refund can win
except NotFundedError as err:
    print(err.code, err.contract_error)      # 4 NotFunded
```

Reads (`get_status`, `get_escrow`) work without a signer; they only simulate.

## Public API

```python
EscrowClient(contract_id, *, rpc_url=TESTNET_RPC_URL,
             network_passphrase=TESTNET_PASSPHRASE, signer=None, server=None,
             base_fee=100, tx_timeout=300, poll_attempts=60,
             approval_expiration_ledgers=100, contract_version_check="off")

client.check_network() -> None
client.create_escrow(*, payee, token, amount, condition_ref, releaser=None,
                     payer=None, refund_after=None, notify_payee=False,
                     refund_to=None, fee_recipient=None, fee_bps=None)
    -> CreateEscrowResult(escrow_id, tx_hash, ledger)
client.get_status(escrow_id) -> EscrowStatus
client.get_escrow(escrow_id) -> Escrow

# Integrator checks: simulation-only and signer-free, like get_status.
client.version() -> str                      # e.g. "3.1.0"; VersionUnavailableError on old deployments
client.is_paused() -> bool
client.get_pause_admin() -> str | None
client.get_allowed_tokens() -> list[str]     # [] means any token is accepted
client.solvency(token) -> SolvencyReport(balance, liabilities, solvent)
client.verify_contract_version() -> None     # explicit check; raises if missing or unsupported
client.release(escrow_id, *, caller=None) -> TxResult(tx_hash, ledger)
client.refund(escrow_id, *, caller=None) -> TxResult(tx_hash, ledger)

# Single-party amendments: the signer is the acting party.
client.create_escrow_with_acceptance(*, payee, token, amount, condition_ref,
                                     releaser=None, payer=None, refund_after=None,
                                     requires_acceptance=True, refund_to=None)
    -> CreateEscrowResult(escrow_id, tx_hash, ledger)
client.accept(escrow_id, *, payee=None) -> TxResult             # signer = payee
client.cancel(escrow_id, *, payer=None) -> TxResult             # signer = payer
client.top_up(escrow_id, amount, *, payer=None) -> TxResult     # signer = payer
client.transfer_payee(escrow_id, new_payee, *, current_payee=None)
    -> TxResult                                                 # signer = current payee

# M-of-N quorum escrows (ADR 0007): the signer pays the fee, each approver
# Keypair signs its own Soroban auth entry.
client.create_escrow_with_releasers(*, payee, token, amount, condition_ref,
                                    releasers, threshold, refund_after=None,
                                    notify_payee=False, refund_to=None,
                                    payer=None)
    -> CreateEscrowResult(escrow_id, tx_hash, ledger)
client.release_with_approvals(escrow_id, approvers) -> TxResult
client.refund_with_approvals(escrow_id, approvers) -> TxResult

# Recurring schedules (ADR 0015). Create, fund and cancel as in the TS SDK.
client.create_schedule(*, payee, token, amount, condition_ref, period_seconds,
                       total_periods, first_due, releaser=None,
                       refund_after_seconds=None, payer=None)
    -> CreateScheduleResult(schedule_id, tx_hash, ledger)       # signer = payer
client.fund_next(schedule_id) -> FundNextResult(escrow_id, tx_hash, ledger)
                                                                # any signer
client.cancel_schedule(schedule_id, *, payer=None) -> TxResult  # signer = payer
client.get_schedule(schedule_id) -> RecurringSchedule           # signer-free
client.approve_schedule_allowance(token, amount, live_until_ledger, *,
                                  schedule_id=None) -> TxResult # signer = payer
```

Each single-party write is authorized by exactly one party, the signer. The actor
arguments (`payer=`, `payee=`, `current_payee=`, `caller=`) default to the
signer; naming anyone else raises `InvalidArgumentError` before any request.
`cancel` only works while the escrow is `Funded`, was created with the
acceptance gate and hasn't been accepted (docs/adr/0010). `top_up` is rejected
on pooled and streamed escrows (`NotSupportedForPooledError`,
`StreamTopUpUnsupportedError`) and while the contract is paused
(`PausedError`). `transfer_payee` refuses the contract's own address as
`new_payee` client-side (`InvalidNewPayee` on-chain). `extend_refund_after`
and `rotate_releaser` need two signatures, which this client can't produce,
so they aren't wrapped.

### Recurring schedules

A payer records a schedule once; any keeper then calls `fund_next` each period
and the contract pulls `amount` from the payer with `transfer_from`, under a
SEP-41 allowance the payer granted the escrow contract. Each period becomes an
ordinary escrow (single payee, single releaser, refund to the payer).

```python
schedule = payer_client.create_schedule(
    payee=PAYEE, token=TOKEN, amount=1_000, condition_ref="sub-42",
    period_seconds=2_592_000, total_periods=12, first_due=int(time.time()),
)
ledger = payer_client.server.get_latest_ledger().sequence
payer_client.approve_schedule_allowance(      # amount defaults to 12 x 1_000
    TOKEN, None, ledger + 600_000, schedule_id=schedule.schedule_id
)

# A cron keeper, any funded account; it only pays the fee:
keeper_client.fund_next(schedule.schedule_id)  # -> FundNextResult(escrow_id=...)
payer_client.cancel_schedule(schedule.schedule_id)
```

- **Allowance amount.** With `amount=None`, `approve_schedule_allowance`
  uses the schedule's `total_periods × amount` (it needs `schedule_id`, and
  the schedule must use `token`). Once periods are funded, size a top-up from
  `RecurringSchedule.allowance_remaining`. Pass `amount=0` to revoke. The
  allowance is per payer, contract and token, not per schedule, and `approve`
  *replaces* the previous value: with several schedules in one token, pass the
  sum.
- **Choosing `live_until_ledger`.** It is a ledger *sequence*, not a
  timestamp. The allowance must still be alive when the last period is funded,
  i.e. at `first_due + period_seconds × (total_periods − 1)` or whenever your
  keeper actually runs. Testnet closes a ledger about every 5 seconds, so take
  the latest ledger and add `seconds_until_last_funding / 5`, plus slack for a
  late keeper. An expired or too-small allowance makes `fund_next` fail with
  `AllowanceExhaustedError`; the payer must `approve` again. The token caps
  how far ahead it accepts (the native SAC's maximum is the network's max
  entry TTL, about a year), so long schedules need a renewal.
- **`fund_next`** funds one period per call and is permissionless: the signer
  needs no tie to the schedule. A late keeper leaves the next period due
  immediately, so read `get_schedule` and call again. It raises
  `ScheduleTooEarlyError`, `ScheduleCompleteError`, `ScheduleCancelledError`,
  `AllowanceExhaustedError`, `PausedError` or `NotFoundError`, and never retries.
- **`cancel_schedule`** only stops future periods; funded period escrows and
  the allowance are untouched.
- `refund_after_seconds` is relative: each period's `refund_after` is its
  funding time plus the window.

Differences from the TypeScript SDK: `approve_schedule_allowance` takes the
signer as the payer (no `payer` signer argument) and can derive its default
amount from `schedule_id`; there is no `scheduleState` /
`scheduleAllowanceNeeded` / `scheduleAllowanceExpirationLedger` helper (use
`RecurringSchedule.allowance_total` / `allowance_remaining` and the arithmetic
above); `create_schedule` raises `InvalidArgumentError` rather than
`ScheduleParamsError`, and does not pre-check the deployment's token allowlist
(the contract answers `DisallowedTokenError`). Error classes and codes are the
contract's (55 `ScheduleTooEarly`, 56 `ScheduleComplete`, 57
`ScheduleCancelled`, 58 `AllowanceExhausted`, 59 `InvalidSchedule`). The
client's testnet/local-only refusal applies unchanged.

### Contract version gate

`contract_version_check` makes the client read `version()` once before its first
write and refuse a contract outside the supported range
(`SUPPORTED_CONTRACT_VERSION_MIN` inclusive, `SUPPORTED_CONTRACT_VERSION_MAX`
exclusive; currently `>=2.0.0 <4.0.0`). The range mirrors the Go SDK
(`sdk-go/version.go`) and the TypeScript SDK (`sdk/src/contract-version.ts`),
and a test fails if the three drift.

| mode | in range | out of range | no `version()` | lookup fails (e.g. RPC error) |
| --- | --- | --- | --- | --- |
| `"off"` (default) | no check | no check | no check | no check |
| `"auto"` | write proceeds | `UnsupportedContractVersionError` | tolerated | write proceeds, not cached: the next write checks again |
| `"required"` | write proceeds | `UnsupportedContractVersionError` | `VersionUnavailableError` | error raised, not cached |

A passing check (or, under `auto`, a tolerated missing `version()`) is cached for
the life of the client. A rejection is not, so the next write checks again.

### Quorum escrows (M-of-N releasers)

`create_escrow_with_releasers` takes 1–10 distinct addresses and a threshold
between 1 and the set size, checked client-side exactly like the contract's
`check_releaser_set` (the escrow contract's own address is rejected). Settle
with `release_with_approvals` / `refund_with_approvals`, passing `Keypair`
objects (never secret strings): at least `threshold` of them, all members of
the escrow's `releasers`, with no duplicates. Fewer than `threshold` raises
`ThresholdNotMetError` before a transaction is sent; a duplicate, empty or
non-member list raises `InvalidArgumentError`.

```python
releasers = [Keypair.random() for _ in range(3)]
created = client.create_escrow_with_releasers(
    payee="G...", token="C...", amount=10_000_000, condition_ref="order-43",
    releasers=[k.public_key for k in releasers], threshold=2,
)
client.release_with_approvals(created.escrow_id, [releasers[0], releasers[2]])
```

A timeout `refund` (after `refund_after`) still works on a quorum escrow with
no approvals. An approver that is also the configured signer signs only the
envelope; its auth entry is rewritten to source-account credentials, so one
key never signs twice.

Argument order and types follow `contract-spec.json`; an offline test fails if
the client and the spec disagree.

`EscrowStatus` is a `str` enum: `FUNDED`, `RELEASED`, `REFUNDED`, `CANCELLED`.
`Escrow` is a frozen dataclass with the contract's `EscrowData` fields
(`payer`, `payee`, `token`, `amount`, `condition_ref`, `status`, `releasers`,
`threshold`, `refund_after`, `notify_payee`, `payees`, `requires_acceptance`,
`accepted_at`, `refund_to`, `release_not_before`, `fee_recipient`,
`fee_bps`). Fields an older deployment lacks are `None`; fields this SDK does
not know yet land, decoded, in `Escrow.extra`.

### Amounts (i128)

Every amount is a Python `int`. Python ints are unbounded, so the client
checks the i128 range (`-(2**127)` to `2**127 - 1`) and that amounts are
positive before sending anything. `bool` and `float` are rejected. Never
round-trip an amount through `float`.

## Errors

Every error derives from `EscrowError`. Contract failures are `ContractError`
subclasses with the contract's `code` and `contract_error` name, one class per
code in the contract's `Error` enum, named like the TypeScript SDK's:

```python
from docforum_escrow import ContractError, NotFoundError, UnauthorizedError

try:
    client.get_escrow(999)
except NotFoundError:          # code 1
    ...
except ContractError as err:   # any other contract code
    print(err.code, err.contract_error)
```

Two names differ from `<Name>Error`: `InvalidAmountContractError` (code 2,
as in the TS SDK) and `OverflowContractError` (code 12; `OverflowError` is a
Python builtin). A code this SDK does not know yet is raised as a plain
`ContractError` with that code and `contract_error == "UnknownContractError"`.
The code map is checked offline against `contract-spec.json`,
`contracts/escrow/src/errors.rs` and the TypeScript SDK's generated map.

Codes are recovered from simulation errors (`HostError: Error(Contract, #n)`)
before any fee is spent, and from the diagnostic events of a transaction that
failed after submission. Non-contract failures:

| Error | Meaning |
|---|---|
| `InvalidArgumentError` | client-side validation failed; nothing was sent (also a `ValueError`) |
| `SignerRequiredError` | a write was called on a client without `signer` |
| `NetworkMismatchError` | public network passphrase, or the RPC serves another network |
| `UnsupportedAuthorizationError` | simulation wants a signature from someone other than the signer (e.g. `notify_payee=True` with another payee) |
| `SimulationFailure` | simulation failed without a contract code |
| `SubmissionFailure` | the transaction was sent but failed without a contract code |
| `RequestTimeoutError` | the transaction was not final after `poll_attempts` |

`to_escrow_error(exc)` applies the same classification as the TypeScript
SDK's `toEscrowError` to any exception or message.

## Signing and authorization

The signer pays the fee and is the `payer` for `create_escrow` and the
`caller` for `release` / `refund`. Its own authorization comes back from
simulation as source-account credentials, which the envelope signature
covers. Passing a `payer` or `caller` other than the signer raises
`InvalidArgumentError`. Any other address-credential auth entry needs a
supplied approver key: `release_with_approvals` / `refund_with_approvals`
sign each supplied approver's entry with a bounded expiration
(`approval_expiration_ledgers` past the latest ledger), and any entry for an
address the client has no key for raises `UnsupportedAuthorizationError`
before the envelope is signed or sent.

## Transaction flow

Each write loads the signer's account, builds an `InvokeHostFunction`
transaction, runs `prepare_transaction` (simulation, footprint, resource fee
and auth), signs, sends, and polls `getTransaction` until the transaction is
final. The return value (the new escrow id for `create_escrow`) is decoded
from the transaction meta. Reads only simulate.

## Tests

### Offline unit tests

```bash
cd sdk-python
pip install -e ".[dev]"
ruff check . && ruff format --check .
mypy
pytest
```

Fully offline: a fake RPC server stands in for the network. They cover i128
boundaries and argument validation, `EscrowData` / `EscrowStatus` decoding,
the arguments each call sends against `contract-spec.json`, the error map
against the contract and the TS SDK, contract-error recovery from simulation
and from failed-transaction diagnostic events, foreign-auth refusal, and the
public-network refusal. CI runs them in `.github/workflows/sdk-python.yml`.

### Integration tests

Kept out of the default run and out of CI, the same policy as the TypeScript
SDK's testnet suite: they depend on testnet liveness and Friendbot's rate
limits.

```bash
cd sdk-python
ESCROW_INTEGRATION=1 pytest -m integration -v
```

By default they target the newest testnet deployment in `deployments.json`
with the native XLM SAC, and generate and Friendbot-fund fresh payer and
payee keypairs on every run, so no secret key is needed or committed.

| Variable | Meaning |
|---|---|
| `ESCROW_INTEGRATION` | must be `1`; otherwise the tests skip |
| `ESCROW_CONTRACT_ID` | optional; another deployed escrow contract |
| `ESCROW_TOKEN_ID` | optional; an allowed SEP-41 token (default: native XLM SAC) |
| `STELLAR_RPC_URL` | optional; defaults to testnet (quickstart: `http://localhost:8000/rpc`) |
| `STELLAR_NETWORK_PASSPHRASE` | optional; defaults to testnet |
| `FRIENDBOT_URL` | optional; defaults to `https://friendbot.stellar.org` |

They cover create → `get_status` → `get_escrow` (every core field checked)
→ `release`, then a refund that must fail with `NotFundedError`; create →
`refund`, then a release that must fail; reads from a client with no signer;
an unknown id → `NotFoundError`; a 2-of-3 quorum create →
`release_with_approvals` with exactly two approver keys; and a recurring
schedule that is created, granted its default allowance, funded for two
periods by an unrelated keeper, then cancelled (a further `fund_next` must fail
with `ScheduleCancelledError`).

## Publishing

Not published. The plan, for review before anything is uploaded:

1. Versioning follows strict semver, `0.x` while the contract is
   testnet-only; a breaking API change bumps the minor version.
2. Releases are tagged `sdk-python-vX.Y.Z`. A workflow builds the sdist and
   wheel (`python -m build`) and publishes with PyPI trusted publishing
   (OIDC, no stored token) from a protected `pypi` environment.
3. The PyPI project name `docforum-escrow` and the trusted publisher are a
   one-time human setup by a maintainer, like the npm org for the TS SDK.

Until then, install from a checkout or a Git URL.
