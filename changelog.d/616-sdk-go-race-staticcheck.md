Issue #616 (Phase E7): the `Go SDK unit tests (offline)` job now runs
`go test -race -count=1 ./...` and a `staticcheck` step pinned to v0.7.0. The
test double `fakeRPC` is safe for concurrent use (a mutex around its recorded
calls and responses), and the new `TestEnsureContractVersionCheckedConcurrent`
drives one `Client` from 32 goroutines in `ContractVersionCheckAuto` and
`ContractVersionCheckRequired` modes, asserting every call passes and `version()`
is looked up exactly once, which backs the "can be shared between goroutines"
claim. `sdk-go/README.md` lists the same check commands as CI. CI and tests
only: no contract or SDK change.
`staticcheck` reported two pre-existing unused helpers (`scvOptionString`,
`decodeOptionString`); they are suppressed with a `//lint:ignore U1000` comment
and a reason rather than deleted.
