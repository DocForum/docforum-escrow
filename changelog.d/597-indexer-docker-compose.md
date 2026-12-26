Issue #597 (Phase E6): added `indexer/docker-compose.yml` to run PostgreSQL,
`subql-node-stellar`, and `subql-query` together with digest-pinned images,
throwaway local credentials, and `DOCFORUM_*` network environment passthrough
(defaulting to testnet with the `src/network.ts` mainnet guard intact).
Documented Docker Compose usage and local quickstart targeting in
`indexer/README.md`.
