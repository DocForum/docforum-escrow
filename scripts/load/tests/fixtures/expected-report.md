# Escrow load test — local network

- Run: 2026-01-15T12:00:00.000Z → 2026-01-15T12:00:12.345Z (12.35s)
- Contract: `CEXAMPLECONTRACT0000000000000000000000000000000000000000`
- Token: `CEXAMPLETOKEN0000000000000000000000000000000000000000000`
- RPC: `http://127.0.0.1:8000/soroban/rpc`
- Escrows requested: 100; channels: 10; payees: 5
- Amount per escrow: 1000 stroops; refund share: 0.1

## Throughput and latency

| Phase | Attempted | Succeeded | Failed | Duration (s) | Throughput (op/s) | p50 (ms) | p90 (ms) | p99 (ms) | max (ms) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| create | 100 | 98 | 2 | 5.5 | 17.82 | 410.5 | 520.25 | 610 | 640.75 |
| settle | 98 | 97 | 1 | 4.25 | 22.82 | 310 | 420 | 500 | 530 |

Latency covers the whole logical operation, including simulation, confirmation and retry waits.
Preflight retries: create 4, settle 1; confirmed stale-footprint create retries: 2.

## Failures

Total: 3

| Class | Count |
|---|---:|
| sequence | 2 |
| rpc-throughput | 1 |

Examples:

- **create / sequence**: tx_bad_seq
- **create / rpc-throughput**: HTTP 429 Too Many Requests
- **settle / sequence**: tx_bad_seq

## Correctness verification

- Escrows checked: 98
- Mismatches: 1
- Duplicate ids: 0
- Verdict: FAIL

| Escrow id | Expected | Actual |
|---|---|---|
| 42 | Released | Funded |

**Overall: FAIL**
