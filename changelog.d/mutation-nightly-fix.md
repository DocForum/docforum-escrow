Fixed the nightly contract mutation run. Until 2026-11-22 it found no mutants, so it passed without
testing anything. Since then it has failed every night, for two reasons. The workflow treated
cargo-mutants' "missed mutants" status (2) as a hard error. It also wrote the report to
`mutants.out/mutants.out`, so the baseline check never found `missed.txt`. The run now accepts
statuses 2 and 3 and writes the report where the baseline script reads it.
`contracts/escrow/tests/mutation_survivors.rs` adds 18 tests that kill 24 of the 27 mutants that had
survived, covering inclusive maximums, undeliverable recipients, settle hooks and storage TTLs. The
3 equivalent survivors are accepted in `contracts/escrow/.cargo/mutants-baseline.txt` with reasons.
