# Escrow load test — local network

- Run: 2026-12-21T07:56:16.617Z → 2026-12-21T08:33:05.477Z (2208.86s)
- Contract: `CBZMNNY4K75KWDXRDOX5JO5DFD6677KS3YUHDYUYLDO7WIST6OXC4GVH`
- Token: `CDMLFMKMMD7MWZP3FKUBZPVHTUEDLSX4BYGYKH4GCESXYHS3IHQ4EIG4`
- RPC: `http://localhost:8000/soroban/rpc`
- Escrows requested: 2000; channels: 20; payees: 5
- Amount per escrow: 1000 stroops; refund share: 0.1

## Throughput and latency

| Phase | Attempted | Succeeded | Failed | Duration (s) | Throughput (op/s) | p50 (ms) | p90 (ms) | p99 (ms) | max (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| create | 2000 | 2000 | 0 | 2015.62 | 0.99 | 12977.99 | 50083.49 | 101054.58 | 190847.37 |
| settle | 2000 | 2000 | 0 | 147.43 | 13.57 | 1038.15 | 1104.16 | 2559.02 | 2607.12 |

Latency covers the whole logical operation, including simulation, confirmation and retry waits.
Preflight retries: create 0, settle 6; confirmed stale-footprint create retries: 11490.

## Failures

Total: 0

## Correctness verification

- Escrows checked: 2000
- Mismatches: 0
- Duplicate ids: 0
- Verdict: PASS

**Overall: PASS**
