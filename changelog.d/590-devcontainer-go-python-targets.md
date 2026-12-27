Issue #590 (Phase E6): added `make dev-go-test`, `make dev-python-test`, and
`make dev-all` targets to run the Go and Python SDK integration suites against
the local quickstart deployment written to `.dev-env.local` by
`make dev-deploy`, added Go 1.25 and Python 3.13 Dev Container features
matching CI (with no container autorun commands), and documented the targets
in `CONTRIBUTING.md`. `make dev` remains unchanged for fast TypeScript runs.
