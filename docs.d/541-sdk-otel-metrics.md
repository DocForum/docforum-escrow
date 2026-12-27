---
file: README.md
section: Telemetry
---
Passing a meter as well records metrics for the same phases, for
dashboards that want rates and distributions instead of single traces:

```ts
const client = new EscrowClient({
  contractId,
  instrumentation: { tracer: await otelTracer(), meter: await otelMeter() },
});
```

The meter gets an `escrow.phase.duration` histogram in milliseconds for
every phase and an `escrow.phase.errors` counter for every failed phase.
Both are tagged with the phase, the contract method and the error class
(`"none"` when the phase passed), and nothing else: no addresses, escrow
ids, transaction hashes or `condition_ref`, so the series stay low
cardinality. `@opentelemetry/api` stays an optional peer dependency, and
with no meter nothing is recorded.
