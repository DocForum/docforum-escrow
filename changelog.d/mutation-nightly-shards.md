The nightly mutation run is divided over four parallel jobs, because one job
reached its 5-hour limit on 2026-12-28 with 86 of 529 mutants untested. A final
job merges the reports and fails on any survivor outside the baseline, or if a
part did not finish. New contract tests cover the 19 mutants that survived in
the escrow migration code. No contract change.
