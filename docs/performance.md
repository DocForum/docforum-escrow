# Performance: high-volume create and settle

**Local network only.** This document and `scripts/load/` describe a
throughput harness for a throwaway local Stellar network. It must never
be pointed at public testnet or mainnet — the script refuses any
non-loopback RPC URL (see `scripts/load/src/config.ts`), and
`ARCHITECTURE_ESSENTIALS.md` hard rule 4 keeps this repo testnet-only
until the Phase E4 security review lands. Local numbers are for
integration planning, not a production guarantee.

Issue: #132 (Phase E7 — verification, testing & release engineering).

## What is measured

| Measurement | How |
|---|---|
| Throughput | Successful `create_escrow` / `release`+`refund` operations ÷ phase wall-clock time, reported as op/s. |
| Latency distribution | Per-operation time from submission to confirmed ledger inclusion (SDK `signAndSend`, which includes RPC round trips), reported as min / p50 / p90 / p99 / max. |
| Failures | Every thrown operation is counted and classified (`sequence`, `rpc-throughput`, `confirmation-timeout`, `insufficient-funds`, `contract-rejection`, `malformed`, `other`), with up to five example messages. |
| Correctness | After the run, every created escrow is re-read with `get_status` and must be in the terminal state the run intended (`Released` or `Refunded`). Duplicate ids also fail the run. A run that creates a thousand escrows quickly but leaves any of them `Funded` is a failed run. |

The harness uses **channel accounts**: N funded source accounts, each
sourcing at most one in-flight transaction. Each channel is the payer
*and* the escrow's `releaser` for the escrows it creates, so settlement
parallelism is also N — no single key has to supply hundreds of
consecutive sequence numbers. `--channels 1` is the deliberate baseline
for the contention the issue describes.

The helper that implements this is exported from the SDK
(`ChannelAccountPool`, see below), so integrators can apply the same
pattern rather than copying the harness.

## Running it locally

Requires Docker, Rust with the `wasm32v1-none` target, the `stellar`
CLI, and Node 22+.

```bash
# 1. Throwaway local network (core + RPC + Friendbot on :8000)
docker run --rm -it -p 8000:8000 --name stellar stellar/quickstart:latest --local

# 2. Build and deploy the contract with an empty allowlist
cd contracts/escrow
cargo build --target wasm32v1-none --release
cd ../..
stellar network add local \
  --rpc-url http://localhost:8000/soroban/rpc \
  --network-passphrase "Standalone Network ; February 2017"
stellar keys generate deployer --network local
curl -s "http://localhost:8000/friendbot?addr=$(stellar keys address deployer)"
CONTRACT_ID=$(stellar contract deploy \
  --wasm contracts/escrow/target/wasm32v1-none/release/docforum_escrow.wasm \
  --source deployer --network local -- \
  --allowed_tokens '[]' --pause_admin "$(stellar keys address deployer)")
# The native asset contract must be *deployed* on a fresh Quickstart, not
# just addressed: `contract id asset` only derives the id. Without this,
# every create_escrow simulation fails with Error(Storage, MissingValue).
stellar contract asset deploy --asset native --source deployer --network local
TOKEN_ID=$(stellar contract id asset --asset native --network local)

# 3. Run the load test
npm ci --prefix sdk && npm run build --prefix sdk
npm ci --prefix scripts/load
npm run load --prefix scripts/load -- \
  --contract-id "$CONTRACT_ID" \
  --token "$TOKEN_ID" \
  --escrows 2000 \
  --channels 20
```

The run writes `scripts/load/out/load-report.json` and
`scripts/load/out/load-report.md` (git-ignored) and exits non-zero if
failures exceed `--max-failures` (default 0) or any escrow's final state
is wrong.

The same thing runs in GitHub Actions: **Actions → Load test (local
network) → Run workflow**
(`.github/workflows/load-test.yml`, `workflow_dispatch`). It boots
Quickstart, deploys with `--allowed_tokens '[]'` and the deployer as `--pause_admin`, runs the harness, and
uploads the report. The job summary shows the generated Markdown.

## Reference results

Recorded on one machine, one commit, against a local Quickstart.

| Item | Value |
|---|---|
| Commit | `f116132a7641ef22b6c153007eea840ffd32397c` |
| Machine | 2 vCPU Intel Xeon @ 2.30GHz, 15 GiB RAM, Linux 6.18.44 (container) |
| Quickstart | `stellar/quickstart@sha256:f71acf58972277966ca954ae24c8cec4c028b1dd7e0ee2d588d50e099e6ae14c` (`--local`) |
| Stellar CLI | 30.0.1 (`f2a7b74175c34585f3b30a1abf42a2d41cbcc390`) |
| Node | v22.23.5 |
| Escrows per run | 250 (see the note below on why not 2,000) |
| Refund share | 0.1 (default) |

| Escrows | Channels | Refund share | Create op/s | Settle op/s | Create p99 | Settle p99 | Failures | Verified |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 250 | 1  | 0.1 | 0.87 | 0.88 | 2547.62 ms | 2547.35 ms | 0 | 250/250, 0 mismatches |
| 250 | 20 | 0.1 | 0.92 | 7.20 | 1419.21 ms | 1194.95 ms | 234 creates | 16/16, 0 mismatches |

The `--channels 1` row is a clean pass: 250 created, 250 settled, no
failures, every escrow in its intended terminal state.

**The `--channels 20` row is not a clean run and must not be read as one.**
234 of 250 creates failed. Only the 16 that succeeded were settled and
verified. It is recorded because the shape of the failure is the finding.

### What the channel sweep shows

Supporting runs on the same machine and commit:

| Channels | Escrows | Creates OK | Create op/s | Settle op/s |
|---:|---:|---:|---:|---:|
| 1  | 250 | 250/250 | 0.87 | 0.88 |
| 2  | 60  | 30/60   | 0.79 | 1.20 |
| 4  | 60  | 15/60   | 0.79 | 2.83 |
| 20 | 250 | 16/250  | 0.92 | 7.20 |

**Settlement scales with `--channels` as the design intends** — 0.88 →
1.20 → 2.83 → 7.20 op/s, close to linear. Each escrow is its own
persistent entry, so settlements do not contend.

**Creation does not scale at all.** It is pinned near 0.8 op/s at every
channel count, which is one successful create per ledger. Adding channels
does not add create throughput; it only adds creates that fail. This
contradicts the expectation stated in the previous version of this
section, that the single-channel row would be materially slower in *both*
phases. It is slower only in the settle phase.

Two distinct failure modes appear, and they should not be conflated:

- At `--channels 2` and `--channels 4` the failed creates surface as
  `TypeError: Cannot read properties of undefined (reading 'switch')`,
  thrown from `SentTransaction.result` → `parseResultXdr` →
  `Spec.funcResToNative` in `@stellar/stellar-sdk`. The transaction failed
  on-chain, so it carries no return value, and the SDK's getter throws on
  the missing value instead of reporting the on-chain error. **The real
  error is masked.** Anyone reading these logs should know the TypeError
  is a symptom, not the cause.
- At `--channels 20` the RPC itself saturates first and returns
  `-32004 preflight queue full; retry later` for 234 of 250 creates. That
  is a property of a 2 vCPU host, not of the contract, and a larger
  machine should push this limit out.

Because the create ceiling holds at 2 and 4 channels, where the preflight
queue is *not* saturated, RPC capacity does not explain it.

### Why 250 escrows and not 2,000

With creation pinned at roughly one per ledger, a 2,000-escrow run costs
about 35 minutes of creates plus 35 minutes of settles per row. The
250-escrow runs reach the same conclusions, and the per-operation
throughput and latency figures are rates, so they do not depend on the
total. A 2,000-escrow run on a larger host is still worth doing before
these numbers are treated as a release gate.

## Known bottlenecks and recommendations

1. **One source account is a hard ceiling.** A Stellar account's sequence
   number allows one in-flight transaction, so a single releaser settling
   hundreds of escrows serialises regardless of RPC capacity. Use channel
   accounts for releasers (one releaser identity per channel, as this
   harness does), or shard escrows across releasers at creation time.
2. **Channel count is the concurrency knob for settlement only.**
   Settle throughput scales with `--channels` until the local RPC or the
   ledger's close cadence becomes the limit. Create throughput does not:
   see bullet 6. A flat settle line means the bottleneck moved to RPC
   throughput; a flat create line is expected.
3. **Ledger close time dominates latency.** Local Quickstart closes
   ledgers on a fixed cadence, so expect per-operation latency in that
   range with a long p99 from confirmation polling. Percentiles are more
   informative than the mean.
4. **Fees are not the limiter at this size.** Soroban resource fees are
   simulated per call; inclusion fees are negligible locally. Channel
   accounts each need their own XLM balance (Friendbot funds 10,000 XLM
   per account on Quickstart), so size `--channels` with fees plus
   escrowed amounts in mind.
5. **Failures should be zero by default.** `--max-failures 0` means any
   failure fails the run; the classification table distinguishes genuine
   contention (`sequence`), RPC overload (`rpc-throughput`), and
   misconfiguration (`insufficient-funds`, `malformed`).
6. **Escrow creation serialises to about one per ledger.** Measured flat
   at ~0.8 op/s across 1, 2, 4 and 20 channels (see Reference results).
   Every creation path writes the same instance-storage counter,
   `DataKey::NextId` (`contracts/escrow/src/internal.rs`, read back by
   `next_escrow_id` in `queries.rs`). Two transactions that write one
   ledger entry cannot both apply in the same ledger, which matches the
   measurement exactly: channel accounts parallelise sequence numbers,
   but they cannot parallelise a single shared contract counter. This is
   consistent with the data and with the code, but it has not been
   isolated by a direct experiment — confirming it, for example with a
   build that assigns ids without a shared counter, is still open. If it
   is confirmed, creation throughput is a contract design question, not a
   tuning one.
7. **Failed operations can surface as a TypeError.** A create that fails
   on-chain has no return value, and `SentTransaction.result` in
   `@stellar/stellar-sdk` throws `Cannot read properties of undefined
   (reading 'switch')` while parsing it. The harness classifies that as
   `other`. Treat it as "the transaction failed and the reason was lost",
   and reach for the ledger or RPC logs for the real error.

## SDK: `ChannelAccountPool`

```ts
import { ChannelAccountPool, Keypair } from "@docforum/escrow-sdk";

const pool = new ChannelAccountPool([Keypair.random(), Keypair.random()]);
await Promise.all(
  escrows.map((escrow) =>
    pool.run(async (channel) => {
      // one in-flight transaction per channel; `channel` is exclusive here
      await client.createEscrow({ ...escrow, payer: channel, releaser: channel.publicKey() });
    }),
  ),
);
```

`acquire()`/`release()` are available for callers that do not want the
callback form; `run()` always releases, including on error. The pool
rejects duplicate or empty channel sets and can be closed to reject
queued waiters. It is network-free, so it is covered by offline tests in
`sdk/tests/channel-accounts.test.ts`.
