Issue #541 (Phase E6): the SDK can now record optional OpenTelemetry
metrics for the `simulate`, `sign`, `submit` and `confirm` phases. Passing
a `meter` in `instrumentation` records an `escrow.phase.duration`
histogram in milliseconds and an `escrow.phase.errors` counter, tagged
with the phase, contract method and error class only. `otelMeter()`
resolves the meter from the optional `@opentelemetry/api` peer. No
contract change, so the generated bindings are unchanged.
