Issue #572 (Phase E7): added an `integration` job to
`.github/workflows/sdk-python.yml`. It starts the same pinned
`stellar/quickstart` service as the Go SDK job, deploys the escrow contract,
and runs `ESCROW_INTEGRATION=1 pytest -m integration`, so Python regressions
against a real contract are caught on PRs. The shared deploy steps moved to
`scripts/deploy-local-integration.sh`, which both SDK integration jobs call,
and the workflow path filters now include `contracts/escrow/src/**`. No
contract or SDK surface change.
