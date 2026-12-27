# Archived contract entries

Soroban can archive persistent contract entries after their storage TTL expires. The SDK exposes two behaviors through `EscrowClientConfig.archivalBehavior`:

- `"error"` (default) leaves restoration to the caller and throws `ArchivedEntryError` when an invocation requires archived state.
- `"auto"` enables the Stellar SDK's restore preamble handling. The SDK restores the required footprint and retries the original invocation once.

```ts
const client = new EscrowClient({
  contractId,
  archivalBehavior: "auto",
  // Needed when a read-only call encounters archived state.
  restoreSigner: restoreAccount,
});

const escrow = await client.getEscrow(escrowId);
```

For state-changing methods, the method's signer (`payer` or `caller`) signs and pays the restore transaction. Read-only methods need no signer for ordinary simulation; in automatic mode, provide `restoreSigner` to authorize and pay for a required restore. If that signer is missing or restoration fails, the SDK throws `ArchivedEntryError` with the method name and original cause. Keep enough XLM available for Soroban resource fees and the storage reserve required by the restore transaction.

Automatic restoration is limited to the SDK's one restore attempt and one retry of the original call. If the retry still reports archived state, the error is returned to the caller; the client does not loop.

## Multisig releaser account

The cheapest mitigation for trust assumption T1 (a leaked releaser key) needs
no contract change: make the releaser a Stellar account controlled by an M-of-N
signer set. `buildMultisigSetup` builds the classic `setOptions` transaction for
that account and refuses any configuration that would lock it out.

```ts
import { buildMultisigSetup } from "@docforum/escrow-sdk";
import { Account } from "@stellar/stellar-sdk";

const { transactions, dryRun } = buildMultisigSetup({
  account: releaserAccount,
  signers: [
    { key: signerA, weight: 1 },
    { key: signerB, weight: 1 },
    { key: signerC, weight: 1 },
  ],
  // Applied to the low, medium and high thresholds unless overridden.
  threshold: 2,
  // Pass the account as loaded from Horizon when you intend to submit;
  // the default has sequence number 0 and is only good for inspection.
  sourceAccount: new Account(releaserAccount, currentSequence),
});

console.log(dryRun.summary);
// Sign and submit the single transaction; it is atomic, so the account is
// never left with signers but not thresholds (or vice versa).
```

Every `setOptions` operation carries the new thresholds, one operation installs
each additional signer, and the master key weight is zeroed **last** — all in a
single transaction. The helper throws:

- `MultisigLockOutError` when the signer weight left after the setup is below
  the high threshold, when the thresholds are not `low <= medium <= high`, or
  when the account's own key is listed as a signer while `removeMasterKey` is
  `true`;
- `MultisigValidationError` for an empty signer list, duplicate signer keys, a
  weight outside `1..255`, or a threshold outside `1..255`.

Pass `removeMasterKey: false` to keep the master key (for example while
migrating); the account's own key is then listed in `signers` and its weight is
applied as the master key weight.

## Dry run

`dryRunMultisigSetup` validates a policy and returns the resulting thresholds,
signer weights and operation count without building a transaction.
`printMultisigDryRun` prints that summary.

```ts
import { dryRunMultisigSetup, printMultisigDryRun } from "@docforum/escrow-sdk";

printMultisigDryRun(
  dryRunMultisigSetup({
    account: releaserAccount,
    signers: [
      { key: signerA, weight: 1 },
      { key: signerB, weight: 1 },
      { key: signerC, weight: 1 },
    ],
    threshold: 2,
  }),
);
```

## Contract version compatibility

The SDK supports contract versions `>=2.0.0 <3.0.0`, exported as
`SUPPORTED_CONTRACT_VERSIONS`. Older contracts take fewer `create_escrow`
arguments than this SDK sends.

```ts
const client = new EscrowClient({ contractId, verifyContractVersion: true });
await client.getStatus(escrowId); // First use checks the version once.
```

| `verifyContractVersion` | When it checks | What rejects the call |
| --- | --- | --- |
| `true` | First network call | An unsupported version, a deployment with no `version()`, or a failed lookup |
| unset, with a `network` preset | First network call | Only a version known to be unsupported |
| unset, without a preset, or `false` | Never automatically | Nothing |

A rejected check throws `UnsupportedContractVersionError`, whose `version` is
`null` for a deployment with no `version()`. A failed RPC lookup isn't cached,
so the next call tries again. On demand, `getContractVersion()` returns the
version (or `null`) and `verifyContractVersion()` applies the strict check.

## Verifying on-chain state

`verifyMultisig(policy, { server })` reads the account's on-chain thresholds and
signer weights from Horizon and reports whether they match the intended policy.
It does not throw on a mismatch — inspect `matches` and `differences`.

```ts
import { verifyMultisig } from "@docforum/escrow-sdk";
import { Horizon } from "@stellar/stellar-sdk";

const result = await verifyMultisig(
  {
    account: releaserAccount,
    signers: [
      { key: signerA, weight: 1 },
      { key: signerB, weight: 1 },
      { key: signerC, weight: 1 },
    ],
    threshold: 2,
  },
  { server: new Horizon.Server("https://horizon-testnet.stellar.org") },
);

if (!result.matches) {
  console.error(result.differences);
}
```

The helpers are client-side only, target testnet, and do not change the escrow
contract surface: the contract still sees one account address.

# Discovering where the id range ends

Contract escrow ids are dense and start at 0, so `next_escrow_id()` is the whole
index a dashboard without its own indexer needs. `client.nextEscrowId()` wraps
it: `0n` means no escrow exists yet and `n` means ids `[0, n)` were all
assigned. `client.getRecentEscrows(count, { before? })` reads that counter once
and walks ids downwards through the batched `getEscrows` read path, chunked
(one `getLedgerEntries` call per 200 ids) with bounded concurrency so a large
`count` cannot flood the RPC. It returns `{ id, escrow, status }` entries
newest-first; a settled escrow whose stored record was reclaimed
(docs/adr/0013) contributes `escrow: undefined` with its terminal `status`,
which `getStatus` still answers. Fewer than `count` entries come back when the
walked range is shorter.

```ts
const nextId = await client.nextEscrowId();          // 0n means no escrows yet
const recent = await client.getRecentEscrows(20);    // newest first
const page = await client.getRecentEscrows(20, { before: recent.at(-1)!.id });
```

# Token-aware amounts

Amounts are raw `bigint` values in the token's smallest unit. The decimals of a SEP-41 token are not guaranteed to be 7 (XLM and most Stellar assets are 7, but arbitrary tokens may differ). Converting by hand is error-prone, and a wrong decimal count means paying 10× or 0.1× the intended amount. Use the amount helpers instead.

## `getTokenInfo(token)`

Reads `decimals`, `symbol` and `name` from the token contract and caches the result per contract address. `client.getTokenInfo(token)` reads over the client's own RPC; the standalone `getTokenInfo(token, source?)` takes an optional `TokenInfoSource` so callers (and tests) can supply their own. Invalid contract addresses, and decimal counts outside `0..38` reported by a contract, throw `AmountError`.

```ts
import { EscrowClient, parseAmount, formatAmount } from "@docforum/escrow-sdk";

const client = new EscrowClient({ contractId });

const info = await client.getTokenInfo(tokenAddress);
// { decimals: 7, symbol: "native", name: "native" } for the XLM SAC

const raw = parseAmount("12.5", info.decimals); // 125000000n
const human = formatAmount(raw, info.decimals); // "12.5"
```

## `parseAmount(value, decimals)`

Converts a decimal string into a `bigint` in the token's smallest unit. Validation is strict:

- Only decimal digits and at most one `.` are accepted. No floats, exponent notation (`1e3`), hex, underscores, signs or whitespace.
- No thousands separators or locale-specific formatting.
- No negative values, including `-0`.
- No excess precision: inputs with more fractional digits than `decimals` are rejected, never silently rounded.
- `decimals` must be an integer between 0 and 38.

Throws `AmountError` (also exported as `InvalidAmountError`) with a descriptive message on any violation.

```ts
parseAmount("12.5", 7);        // 125000000n
parseAmount("0.0000001", 7);   // 1n
parseAmount("12.5", 2);        // 1250n
parseAmount("12.5", 0);        // throws AmountError
parseAmount("0.00000001", 7);  // throws AmountError (8 fractional digits)
parseAmount("1e3", 7);         // throws AmountError
parseAmount("1,000", 7);       // throws AmountError
parseAmount("-0", 7);          // throws AmountError
```

## `formatAmount(amount, decimals)`

Converts a `bigint` in the token's smallest unit into a normalised decimal string. Trailing fractional zeros are trimmed, and the fractional part is omitted when zero. Negative values are rejected.

```ts
formatAmount(125000000n, 7); // "12.5"
formatAmount(12500000n, 0);  // "12500000"
formatAmount(12500000n, 2);  // "125000"
formatAmount(1n, 7);         // "0.0000001"
```

## `formatAmountLocale(value, decimals, options)`

Formats a raw `bigint` amount for a locale. The integer part uses the
locale's grouping (from `Intl.NumberFormat`), and the exact fractional digits
use the locale's decimal separator. No amount arithmetic goes through
`Number`, so amounts above `Number.MAX_SAFE_INTEGER` stay exact.

`options.locale` is a BCP 47 tag. `minimumFractionDigits` pads trailing
zeros; `maximumFractionDigits` defaults to `decimals` and rejects an amount
whose exact fraction is longer instead of rounding it.

```ts
formatAmountLocale(12345675000000n, 7, { locale: "en-US" }); // "1,234,567.5"
formatAmountLocale(12345675000000n, 7, { locale: "de-DE" }); // "1.234.567,5"
formatAmountLocale(12345675000000n, 7, { locale: "fr-FR" }); // "1\u202f234\u202f567,5"
formatAmountLocale(12345675000000n, 7, { locale: "hi-IN" }); // "12,34,567.5"
formatAmountLocale(125000000n, 7, { locale: "de-DE", minimumFractionDigits: 2 }); // "12,50"
```

## `parseAmountLocale(text, decimals, options)`

Parses a decimal string written with a locale's grouping and decimal
separators, then delegates the validated digits to `parseAmount`. Grouping is
optional, but when present it must use the locale's group sizes. Foreign
separators, a repeated decimal separator, misplaced groups, signs and
excess precision are rejected with `AmountError`.

```ts
parseAmountLocale("1,234,567.5", 7, { locale: "en-US" }); // 12345675000000n
parseAmountLocale("1.234.567,5", 7, { locale: "de-DE" }); // 12345675000000n
parseAmountLocale("1\u202f234\u202f567,5", 7, { locale: "fr-FR" }); // 12345675000000n
parseAmountLocale("12,34,567.5", 7, { locale: "hi-IN" }); // 12345675000000n
parseAmountLocale("1.234,5", 7, { locale: "en-US" }); // throws AmountError
```

For every locale, `parseAmountLocale(formatAmountLocale(raw, decimals, { locale }), decimals, { locale })` returns `raw` unchanged.

## Property: `format(parse(x)) == normalise(x)`

`sdk/tests/amounts.test.ts` includes property tests asserting that for any valid input string `x` and decimals `d`, `formatAmount(parseAmount(x, d), d)` equals `normaliseAmount(x, d)` (leading and trailing zeros trimmed), and that any raw `bigint` round-trips through `formatAmount` and `parseAmount` unchanged.

## Example: creating an escrow with a token-aware amount

```ts
import { EscrowClient, parseAmount } from "@docforum/escrow-sdk";

const client = new EscrowClient({ contractId });
const info = await client.getTokenInfo(token);
const amount = parseAmount("12.5", info.decimals);
await client.createEscrow({ payer, payee, token, amount, conditionRef, releaser });
```

The amount helpers are additive and follow strict semver for the SDK. Existing callers that pass raw `bigint` amounts continue to work unchanged.

## Releaser rotation

For a funded single-releaser escrow, use `prepareRotateReleaser`. For an
M-of-N escrow, use `prepareRotateReleaserWithApprovals` and provide at least
the configured threshold of distinct current releasers. The outgoing
releaser may approve its own replacement. The payer must also authorize
unless the payer is included among the approvers.

The prepare call validates escrow status, quorum, and releaser membership
before simulation. Each required signer signs their own authorization entry.
Merge the signed copies and submit them using the transaction source:

```ts
const prepared = await client.prepareRotateReleaserWithApprovals({
  escrowId,
  approvers: [releaserA, releaserB],
  oldReleaser: releaserA.publicKey(),
  newReleaser: replacement.publicKey(),
  source: submitter.publicKey(),
});

const signedByA = await client.signRotationAuth(prepared, releaserA);
const signedByB = await client.signRotationAuth(prepared, releaserB);
const signedByPayer = await client.signRotationAuth(prepared, payer);

await client.submitRotation(
  [signedByA, signedByB, signedByPayer],
  submitter,
);
```

If the payer is one of the approvers, that signer signs only once. Authorization
entries expire after the configured ledger window; collect signatures and
submit before `expiresAtLedger`.

## Transaction lifecycle

`submitSigned` owns the submit-and-confirm lifecycle, so callers don't have to
reinvent it on a congested or flaky RPC. Tune it once on the client, or per
call:

```ts
const client = new EscrowClient({
  contractId,
  transaction: { sendTimeoutMs: 15_000, confirmTimeoutMs: 60_000 },
});

const result = await client.submitSigned(signedXdr, {
  // Runs before anything is sent: persist the hash first.
  onTransactionHash: (hash) => db.saveSubmission(orderId, hash),
  transaction: { maxTryAgainLaterAttempts: 3 },
});
```

| Option | Default | Applies to |
| --- | --- | --- |
| `simulateTimeoutMs` | 30 000 | simulation in `prepareCreateEscrow`, `prepareRelease`/`prepareRefund`, `prepareLifecycleCall` (`RequestTimeoutError`) |
| `sendTimeoutMs` | 30 000 | each `sendTransaction` request |
| `confirmTimeoutMs` | 120 000 | total wait for confirmation |
| `maxTryAgainLaterAttempts` | 5 | resends after `TRY_AGAIN_LATER` |
| `tryAgainLaterBackoffMs` | 1 000 | first backoff, doubling per retry |

Retry semantics:

- **The hash comes first.** `onTransactionHash` is awaited before the send; if
  it throws, nothing is submitted.
- **`TRY_AGAIN_LATER`** means the node did not accept the transaction, so the
  SDK resends the *same* envelope (a fee-bump keeps the same inner
  transaction) with exponential backoff. Past the budget it throws
  `TryAgainLaterExhaustedError`; it is then safe to submit again later.
- **A send that times out is never resent**: the transaction may already be in
  the mempool. The SDK waits for the hash instead.
- **On a confirm timeout** the SDK looks the hash up with `getTransaction`
  rather than resubmitting. A transaction that landed after the timeout is
  reported as success. If its status is still unknown it throws
  `TransactionPendingError` with `hash`: check that hash later before retrying.
- An on-chain failure throws `TransactionFailedError` with `hash`.

## Pooled quorum creation

`createPooledQuorumEscrow` creates a pooled escrow settled by an M-of-N
releaser set. Creation moves no tokens. Contributors call `contribute` until
the `fundingTarget` is reached; then the required number of distinct
releasers can approve the release with `releaseWithApprovals`.

```ts
const { closeTime } = await client.getLedgerTime({ maxAgeMs: 0 });
const { escrowId, txHash } = await client.createPooledQuorumEscrow({
  creator,
  payee,
  token,
  fundingTarget: 1_000_000n,
  conditionRef: "order-123",
  releasers: [releaserA, releaserB, releaserC],
  threshold: 2,
  fundingDeadline: closeTime + 3_600n,
});
```

`fundingDeadline` is unix seconds and must be later than the latest ledger
close time. The SDK reads that ledger time immediately before creation.
`releasers` must contain 1 to `MAX_RELEASERS` distinct addresses, and
`threshold` must be an integer between 1 and the set size. The method returns
the new `escrowId` and submitted transaction's `txHash`.
