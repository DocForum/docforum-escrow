Fixed the indexer stopping at its first real escrow event. SubQuery's sandbox
lacks globals that `@stellar/stellar-sdk` needs, so the mappings now decode with
`@stellar/stellar-base` and load `TextEncoder`/`TextDecoder` from Node's `util`.
A new test runs the built bundle in SubQuery's own sandbox.
Also fixed `attester` being dropped when the sandbox is an older `vm2`, as in
SubQuery's Docker images.
