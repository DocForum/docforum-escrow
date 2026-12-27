---
"@docforum/escrow-sdk": minor
---

Add SDK instrumentation events for RPC provider health changes and read
failover (issue #540). Provider URLs are emitted without query strings,
health events are edge-triggered, and tracer integrations receive matching
`escrow.rpc.health` / `escrow.rpc.failover` spans. No contract change.
