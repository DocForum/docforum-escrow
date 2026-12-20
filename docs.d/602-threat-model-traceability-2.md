---
file: docs/threat-model.md
after: "| T19 — Contributor-resource exhaustion"
---
| T20 — Multiple contract deployments | — | **Residual risk: accepted (operational)**: no on-chain test can cover integrator bookkeeping; retain old contract IDs, reconcile per deployment and settle old escrows before retiring an ID (ADR 0005) |
| T21 — `refund_to` unable to receive, or set wrongly | `tests/sponsored_refund.rs::releaser_refund_goes_to_refund_to_not_the_funder`, `::timeout_refund_by_a_stranger_goes_to_refund_to`, `::create_escrow_rejects_the_contract_as_refund_to`, `::refund_to_is_fixed_at_creation_and_visible_via_get_escrow` | Covered (wrong or unreachable destination chosen by the funder remains residual risk; no setter or fallback by design) |
| T22 — Payee key compromise or loss | `tests/transfer_payee.rs::transfer_payee_updates_stored_payee`, `::release_after_transfer_pays_new_payee_not_old`, `::transfer_payee_rejects_stranger`, `::transfer_payee_rejects_contract_address_as_new_payee`, `::transfer_payee_rejects_payer_as_new_payee`, `::transfer_payee_fails_without_the_current_payees_signature` | Covered (rotation only; a lost payee key cannot sign, so there is no payee-side recovery) |
| T23 — Planned Phase E5 features would change the trust model | — | **Residual risk: accepted (per feature)**: milestones and disputes are not implemented; each feature needs its own threat, tests and delta review before landing |
