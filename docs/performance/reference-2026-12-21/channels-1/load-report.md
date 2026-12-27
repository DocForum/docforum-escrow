# Escrow load test — local network

- Run: 2026-12-21T08:33:08.141Z → 2026-12-21T09:46:42.168Z (4414.03s)
- Contract: `CC7VZY4XCGGVNWS3EXK2NJ5DJZL7NWD6GWLP4L3AKXO6N35I4YTI3QLF`
- Token: `CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4`
- RPC: `http://localhost:8000/soroban/rpc`
- Escrows requested: 2000; channels: 1; payees: 5
- Amount per escrow: 1000 stroops; refund share: 0.1

## Throughput and latency

| Phase | Attempted | Succeeded | Failed | Duration (s) | Throughput (op/s) | p50 (ms) | p90 (ms) | p99 (ms) | max (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| create | 2000 | 2000 | 0 | 2193.81 | 0.91 | 1023.16 | 1031.31 | 2530.24 | 2547.12 |
| settle | 2000 | 2000 | 0 | 2206.23 | 0.91 | 1024.41 | 1031.88 | 2530.37 | 2543 |

Latency covers the whole logical operation, including simulation, confirmation and retry waits.
Preflight retries: create 0, settle 0; confirmed stale-footprint create retries: 0.

## Failures

Total: 0

## Correctness verification

- Escrows checked: 2000
- Mismatches: 0
- Duplicate ids: 0
- Verdict: PASS

**Overall: PASS**
