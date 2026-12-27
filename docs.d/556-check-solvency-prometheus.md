---
file: docs/threat-model.md
section: Solvency monitoring (issue #39)
---
Prometheus scraping via `node_exporter` textfile collector (issue #556):
`docforum-escrow check-solvency --format prometheus` emits
`docforum_escrow_token_balance`, `docforum_escrow_token_liabilities`,
`docforum_escrow_token_shortfall`, `docforum_escrow_solvent` (labelled with
`contract` and `token`), and `docforum_escrow_check_timestamp_seconds` in base
units while still exiting `1` on a shortfall. Write to a temporary file and
rename atomically (ignoring exit code `1` only for the rename so the shortfall
metric is still published):

```cron
* * * * * /bin/sh -c 'tmp=/var/lib/node_exporter/textfile_collector/docforum_escrow.prom.$$; docforum-escrow check-solvency --contract-id "$CONTRACT_ID" --tokens "$TOKENS" --format prometheus > "$tmp"; rc=$?; if [ "$rc" -eq 0 ] || [ "$rc" -eq 1 ]; then mv "$tmp" /var/lib/node_exporter/textfile_collector/docforum_escrow.prom; else rm -f "$tmp"; fi; exit "$rc"'
```
