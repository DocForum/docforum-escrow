Closed the test gaps the nightly contract mutation run has reported since 2026-12-24.
`contracts/escrow/tests/mutation_survivors.rs` adds 11 tests aimed at the 14 unaccepted survivors:
the milestone release-time, acceptance and schedule-consistency guards, the zero-fee and zero-payout
legs, the payee callback, the terminal `released` event, the milestone schedule's storage TTL, the
terminal-status check, and payee consent in `create_escrow_from`. Some of these guards can't be
reached through a public entry point today, so their tests write the stored record directly. No
contract change.
