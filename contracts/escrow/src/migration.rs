//! Consent-based migration of a funded escrow between immutable deployments.
//!
//! The source deployment moves the token first and then calls `import_from` on
//! the destination. Soroban rolls the whole call tree back if the import or
//! any validation fails, so the record and its funds cannot split. The
//! destination accepts calls only from a source address explicitly registered
//! by its deployment custodian; an arbitrary contract cannot submit fabricated
//! escrow data.

use crate::*;

#[contractimpl]
impl EscrowContract {
    /// Trust an old immutable deployment as a migration source. The
    /// deployment custodian is the only address that may change this list;
    /// the list is otherwise independent of the emergency deposit pause.
    pub fn allow_migration_source(env: Env, source: Address) -> Result<(), Error> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::PauseAdmin)
            .ok_or(Error::MigrationUnauthorized)?;
        admin.require_auth();
        if source == env.current_contract_address() {
            return Err(Error::MigrationInvalidData);
        }
        env.storage()
            .persistent()
            .set(&DataKey::MigrationSource(source), &true);
        Ok(())
    }

    /// Read whether `source` was explicitly trusted by this deployment.
    pub fn is_migration_source(env: Env, source: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::MigrationSource(source))
            .unwrap_or(false)
    }

    /// Export one ordinary funded escrow to an allowlisted new deployment.
    /// The payer and at least the escrow's releaser threshold must authorize
    /// this exact call. Approvals are not stored and cannot be replayed.
    ///
    /// The first protocol intentionally excludes pooled, streamed and
    /// milestone escrows because those have additional per-escrow storage;
    /// they remain safely operable on their original immutable deployment.
    pub fn export_to(
        env: Env,
        escrow_id: u64,
        new_contract: Address,
        payer: Address,
        approvers: Vec<Address>,
    ) -> Result<u64, Error> {
        Self::extend_instance_ttl(&env);
        if new_contract == env.current_contract_address() {
            return Err(Error::MigrationInvalidData);
        }
        let data = Self::load(&env, escrow_id)?;
        Self::check_active(&data)?;
        if data.status != EscrowStatus::Funded
            || data.payer != payer
            || env.storage().persistent().has(&DataKey::Pooled(escrow_id))
            || env.storage().persistent().has(&DataKey::Vesting(escrow_id))
            || env
                .storage()
                .persistent()
                .has(&DataKey::Milestones(escrow_id))
        {
            return Err(Error::MigrationUnsupported);
        }
        payer.require_auth();
        Self::check_approvals(&env, &data, &approvers)?;

        // Move the exact balance before importing. If the destination rejects
        // the call, the host reverts this transfer along with the import.
        let token_client = token::Client::new(&env, &data.token);
        let source = env.current_contract_address();
        let before = token_client.balance(&source);
        let transfer = token_client.try_transfer(&source, &new_contract, &data.amount);
        if !matches!(transfer, Ok(Ok(()))) {
            return Err(Error::MigrationBalanceMismatch);
        }
        let after = token_client.balance(&source);
        if before.checked_sub(after) != Some(data.amount) {
            return Err(Error::MigrationBalanceMismatch);
        }

        let destination = EscrowContractClient::new(&env, &new_contract);
        let new_id = destination.import_from(&source, &escrow_id, &data);

        // The destination has accepted the record and owns the funds now.
        // Keep a terminal status and an audit mapping on the source so the old
        // id cannot be settled again and callers can discover the new id.
        env.storage()
            .persistent()
            .remove(&DataKey::Escrow(escrow_id));
        env.storage()
            .persistent()
            .set(&DataKey::Status(escrow_id), &EscrowStatus::Migrated);
        env.storage().persistent().set(
            &DataKey::MigrationTarget(escrow_id),
            &(new_contract, new_id),
        );
        Self::sub_liability(&env, &data.token, data.amount)?;
        env.storage().persistent().extend_ttl(
            &DataKey::Status(escrow_id),
            SETTLED_ESCROW_TTL_THRESHOLD,
            SETTLED_ESCROW_EXTEND_TO,
        );
        env.storage().persistent().extend_ttl(
            &DataKey::MigrationTarget(escrow_id),
            SETTLED_ESCROW_TTL_THRESHOLD,
            SETTLED_ESCROW_EXTEND_TO,
        );
        env.events().publish(
            (symbol_short!("migrate"), escrow_id),
            (new_contract, new_id),
        );
        Ok(new_id)
    }

    /// Import a record only when called by the source deployment itself and
    /// only when that source has been allowlisted by this deployment's
    /// custodian. The caller cannot choose the destination id: allocation is
    /// local and monotonic, so an import cannot overwrite an existing escrow.
    pub fn import_from(
        env: Env,
        source_contract: Address,
        source_escrow_id: u64,
        data: EscrowData,
    ) -> Result<u64, Error> {
        Self::extend_instance_ttl(&env);
        if env.invoker() != source_contract
            || !Self::is_migration_source(env.clone(), source_contract)
            || source_contract == env.current_contract_address()
        {
            return Err(Error::MigrationUnauthorized);
        }
        if data.status != EscrowStatus::Funded
            || data.amount <= 0
            || data.payees.is_empty()
            || data.releasers.is_empty()
            || data.threshold == 0
            || data.threshold > data.releasers.len()
        {
            return Err(Error::MigrationInvalidData);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Pooled(source_escrow_id))
            || env
                .storage()
                .persistent()
                .has(&DataKey::Vesting(source_escrow_id))
            || env
                .storage()
                .persistent()
                .has(&DataKey::Milestones(source_escrow_id))
        {
            return Err(Error::MigrationUnsupported);
        }
        let new_id = Self::next_id(&env)?;
        Self::write_escrow(&env, new_id, &data);
        env.storage()
            .persistent()
            .set(&DataKey::Status(new_id), &EscrowStatus::Funded);
        Self::add_liability(&env, &data.token, data.amount)?;
        Self::extend_escrow_ttl(&env, new_id, data.refund_after);
        Ok(new_id)
    }

    /// Returns the destination contract and id recorded by a successful
    /// export, if this source deployment has migrated the id.
    pub fn get_migration_target(env: Env, escrow_id: u64) -> Option<(Address, u64)> {
        env.storage()
            .persistent()
            .get(&DataKey::MigrationTarget(escrow_id))
    }
}
