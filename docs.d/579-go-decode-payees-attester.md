---
file: ROADMAP.md
section: Phase E6 — SDK & integrator tooling
---
- [x] Go SDK decode `payees` and `attester` in `Escrow` (issue #579): `GetEscrow` decodes `Payees` (`[]PayeeShare`) and `Attester` (`[]byte`, 32 bytes or `nil`) by field name while keeping older pre-split deployments decodable.
