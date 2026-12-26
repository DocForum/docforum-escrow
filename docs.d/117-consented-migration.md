---
file: ARCHITECTURE_ESSENTIALS.md
after: "rotate_releaser_with_approvals(escrow_id, approvers, old_releaser, new_releaser)"
---
configure_migration_sources(admin, sources) -> result // one-time immutable allowlist of trusted old deployments
export_to(escrow_id, new_contract) -> new_escrow_id // payer + sole releaser consent; ordinary funded escrows
export_to_with_approvals(escrow_id, new_contract, approvers) -> new_escrow_id // quorum releasers + payer consent
import_from(source, source_escrow_id, data) -> new_escrow_id // callable only by an allowlisted, authorizing source
