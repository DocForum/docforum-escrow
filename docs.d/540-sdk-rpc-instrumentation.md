---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] SDK RPC instrumentation events (issue #540): `RpcProviderPool` reports
  sanitized endpoint health changes and read failovers through the existing
  `onEvent` hook and tracer, including priority, latest ledger, lag and error
  class; no contract change.
