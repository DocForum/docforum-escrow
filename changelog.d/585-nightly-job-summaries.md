Issue #585 (Phase E7): both nightly workflows now write a job summary. The
testnet soak runs vitest with the JSON reporter and `scripts/soak-summary.mjs`
turns it into a per-file passed/failed/skipped table with the failure
classification and the contract id tested, on green and failed runs alike.
`scripts/mutation-baseline.mjs check` now heads its summary with total,
caught, missed, timeout and unviable counts from the `mutants.out` lists,
above the new-survivor list it already wrote, and writes a summary even when
the mutation run did not finish. No contract or SDK surface change.
