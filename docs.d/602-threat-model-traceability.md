---
file: docs/threat-model.md
after: "| T11 — Malicious or failing release callback"
---
| T12 — Pause custodian compromised, lost, or malicious | `tests/pause.rs::pause_blocks_new_deposits_and_emits_an_event`, `::pause_and_unpause_reject_everyone_but_the_custodian`, `::release_still_pays_the_payee_while_paused`, `::a_long_pause_never_traps_funds_already_escrowed` | Covered (new deposits only; lost custodian key is residual operational risk, hold as multisig) |
