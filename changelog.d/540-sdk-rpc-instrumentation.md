Issue #540 (Phase E6): the TypeScript SDK now reports RPC provider health
changes and read failovers through the existing instrumentation hook and
tracer. Endpoint query strings are stripped, health events are emitted only
on state changes, and the uninstrumented path remains unchanged.
