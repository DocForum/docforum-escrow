---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] SDK pooled quorum creation (issue #535): `createPooledQuorumEscrow` wraps
  `create_pooled_quorum_escrow` with fresh ledger-time deadline validation and
  the existing releaser-set rules. Offline tests, fake-client support and
  public API documentation added; no contract or binding change.
