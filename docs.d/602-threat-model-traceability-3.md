---
file: docs/threat-model.md
after: "| T24 — Front"
---
| T25 — `attester` key compromised, lost, or attestation replayed | `tests/attestation.rs::release_with_attestation_pays_payee_and_marks_released`, `::release_with_attestation_rejects_bad_signature`, `::release_with_attestation_rejects_wrong_network`, `::release_with_attestation_rejects_cross_contract_replay`, `::release_with_attestation_cannot_be_replayed`, `::releaser_can_still_release_an_attested_escrow` | Covered (no attester rotation or revocation once set; compromised attester stays valid until each escrow settles) |
| T26 — Keeper drains a schedule beyond the payer's authorisation | `tests/recurring.rs::fund_next_rejects_an_early_trigger`, `::fund_next_stops_when_the_allowance_runs_out`, `::fund_next_respects_allowance_expiration`, `::late_trigger_funds_one_period_at_a_time`, `::cancel_stops_future_periods_and_leaves_escrows_alone`, `::complete_schedule_rejects_further_funding` | Covered |
