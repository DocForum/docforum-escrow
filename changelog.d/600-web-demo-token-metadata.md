Issue #600 (Phase E6): updated `examples/web-demo` to read each token's real
decimals and symbol via `getTokenInfo` instead of assuming 7-decimal XLM. Added
debounced token-metadata state handling (`idle`, `loading`, `ready`, `invalid`,
`error`) with stale-response suppression, blocked creation until decimals are
known, re-validated amounts on token changes, formatted loaded escrow amounts
with real metadata (or raw base units with a note while loading/on error), and
added offline unit tests for the pure state-machine helper in `sdk/tests/`. No
contract or SDK public surface changes.
