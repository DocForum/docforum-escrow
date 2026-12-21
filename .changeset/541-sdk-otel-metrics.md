---
"@docforum/escrow-sdk": minor
---

Add optional OpenTelemetry metrics for transaction phases (issue #541).
`InstrumentationOptions` now accepts a structurally typed `meter`, and
`otelMeter()` resolves one from the optional `@opentelemetry/api` peer the
same way `otelTracer()` does. With a meter, each phase records an
`escrow.phase.duration` histogram in milliseconds and each failed phase
adds to an `escrow.phase.errors` counter. Both carry only the phase, the
contract method and the error class, never addresses, ids or
`condition_ref`. Without a meter nothing is recorded and the
uninstrumented path is unchanged. Additive only; no contract change.
