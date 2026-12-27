---
file: ARCHITECTURE_ESSENTIALS.md
after: "change was involved."
---

### Python SDK event history (issue #569)

The Python SDK exposes get_events and iter_events for contract-scoped,
cursor-paginated Soroban event history. Lifecycle events expose their escrow
ID and raw native payload; documented non-lifecycle events expose typed
fields; unknown event topics and payloads remain available as raw native values.
RPC retention limits are surfaced as EventCursorExpiredError.
