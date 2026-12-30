`scripts/deploy` records the constructor's `token_caps` in `deployments.json`,
the bundled SDK records and `docs/testnet-deployments.md`. It also checks
`--token-caps` before uploading: amounts must be quoted (large unquoted numbers
were silently rounded), and a repeated token is rejected.
