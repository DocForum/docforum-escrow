//! Consent-gated migration of ordinary funded escrows between deployments.

use crate::*;
use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};

#[contractimpl]
impl EscrowContract {
    /// Sets, once, the older deployments this one accepts escrows from. Only
    /// the pause admin may call it, and the list can't be changed afterwards.
    /// Kept out of `__constructor` so the constructor's arguments stay the same.
    // Scout's `dynamic-storage`: the list is written once, by the admin, and
    // its length is bounded below.
    #[allow(unknown_lints, dynamic_storage)]
    pub fn configure_migration_sources(
        env: Env,
        admin: Address,
        sources: Vec<Address>,
    ) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        let pause_admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::PauseAdmin)
            .ok_or(Error::Unauthorized)?;
        if admin != pause_admin
            || env
                .storage()
                .instance()
                .has(&DataKey::TrustedMigrationSources)
        {
            return Err(Error::Unauthorized);
        }
        admin.require_auth();
        if sources.is_empty() || sources.len() > MAX_MIGRATION_SOURCES {
            return Err(Error::MigrationNotAllowed);
        }
        env.storage()
            .instance()
            .set(&DataKey::TrustedMigrationSources, &sources);
        Ok(())
    }

    /// Moves one ordinary funded escrow to a trusted newer deployment.
    ///
    /// The payer and the sole releaser both authorize this operation. The
    /// receiver calls `import_from` on the destination, which transfers the
    /// exact token balance and stores the same escrow terms. Soroban makes the
    /// nested call atomic: if import, transfer, or any validation fails, the
    /// source escrow remains untouched.
    pub fn export_to(env: Env, escrow_id: u64, new_contract: Address) -> Result<u64, Error> {
        Self::extend_instance_ttl(&env);
        let data = Self::load(&env, escrow_id)?;
        Self::check_migratable(&env, escrow_id, &data)?;
        if data.threshold != 1 {
            return Err(Error::ThresholdNotMet);
        }
        let releaser = data.releasers.get(0).ok_or(Error::InvalidReleaser)?;
        releaser.require_auth();
        data.payer.require_auth();
        Self::call_import(&env, escrow_id, &new_contract, &data)
    }

    /// Quorum counterpart of [`export_to`]. Every releaser in `approvers`
    /// authorizes the exact invocation, at least the stored threshold must be
    /// present, and the payer also authorizes the migration.
    pub fn export_to_with_approvals(
        env: Env,
        escrow_id: u64,
        new_contract: Address,
        approvers: Vec<Address>,
    ) -> Result<u64, Error> {
        Self::extend_instance_ttl(&env);
        let data = Self::load(&env, escrow_id)?;
        Self::check_migratable(&env, escrow_id, &data)?;
        Self::check_approvals(&env, &data, &approvers)?;
        data.payer.require_auth();
        Self::call_import(&env, escrow_id, &new_contract, &data)
    }

    /// Imports an escrow only when called by an explicitly trusted source
    /// deployment. `source.require_auth()` is intentional: it prevents an
    /// externally supplied source address from being used to mint a fake
    /// escrow, even if a caller knows an address on the allowlist.
    pub fn import_from(env: Env, source: Address, data: EscrowData) -> Result<u64, Error> {
        Self::extend_instance_ttl(&env);
        // An import is a deposit, so the emergency pause covers it
        // (docs/adr/0011). The export reverts and the source is untouched.
        if Self::is_paused(env.clone()) {
            return Err(Error::Paused);
        }
        let trusted: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::TrustedMigrationSources)
            .unwrap_or_else(|| Vec::new(&env));
        if !Self::contains(&trusted, &source) {
            return Err(Error::MigrationInvalidSource);
        }
        source.require_auth();
        // The source rejects pooled, streamed and milestone escrows. Their
        // records live in its storage, so they can't be checked from here.
        if data.status != EscrowStatus::Funded {
            return Err(Error::MigrationNotAllowed);
        }
        Self::validate_import(&env, &data)?;

        let id = Self::next_id(&env)?;
        let token_client = token::Client::new(&env, &data.token);
        let contract = env.current_contract_address();
        let balance_before = token_client.balance(&contract);
        token_client.transfer(&source, &contract, &data.amount);
        let balance_after = token_client.balance(&contract);
        if balance_after.checked_sub(balance_before) != Some(data.amount) {
            return Err(Error::BalanceMismatch);
        }
        Self::add_liability(&env, &data.token, data.amount)?;
        Self::write_escrow(&env, id, &data);
        env.storage()
            .persistent()
            .set(&DataKey::Status(id), &data.status);
        Self::extend_escrow_ttl(&env, id, data.refund_after);
        Self::publish_state(&env, symbol_short!("migrate"), id, &data);
        Ok(id)
    }

    fn check_migratable(env: &Env, escrow_id: u64, data: &EscrowData) -> Result<(), Error> {
        if data.status != EscrowStatus::Funded
            || env.storage().persistent().has(&DataKey::Pooled(escrow_id))
            || env.storage().persistent().has(&DataKey::Vesting(escrow_id))
            || env
                .storage()
                .persistent()
                .has(&DataKey::Milestones(escrow_id))
        {
            return Err(Error::MigrationNotAllowed);
        }
        Ok(())
    }

    fn validate_import(env: &Env, data: &EscrowData) -> Result<(), Error> {
        let allowed_tokens: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::AllowedTokens)
            .unwrap_or_else(|| Vec::new(env));
        if !allowed_tokens.is_empty() && !Self::contains(&allowed_tokens, &data.token) {
            return Err(Error::DisallowedToken);
        }
        Self::check_token_cap(env, &data.token, data.amount)?;
        if data.amount <= 0
            || data.releasers.is_empty()
            || data.threshold == 0
            || data.threshold > data.releasers.len()
            || data.payees.is_empty()
            || data.payees.len() > MAX_PAYEES
            || data.refund_to == env.current_contract_address()
        {
            return Err(Error::MigrationNotAllowed);
        }
        // Same share rules as a new escrow: positive, never this contract,
        // and 10,000 bps in total.
        let mut total_bps: u32 = 0;
        for share in data.payees.iter() {
            if share.basis_points == 0 || share.payee == env.current_contract_address() {
                return Err(Error::MigrationNotAllowed);
            }
            total_bps = total_bps
                .checked_add(share.basis_points)
                .ok_or(Error::MigrationNotAllowed)?;
        }
        if total_bps != 10_000 {
            return Err(Error::MigrationNotAllowed);
        }
        Self::check_releaser_set(env, &data.releasers, data.threshold)?;
        Ok(())
    }

    fn call_import(
        env: &Env,
        escrow_id: u64,
        new_contract: &Address,
        data: &EscrowData,
    ) -> Result<u64, Error> {
        let source = env.current_contract_address();
        // The destination performs the token transfer one call deeper, but
        // the source contract is the token transfer's `from` address. Grant
        // that exact nested invocation before entering the destination.
        env.authorize_as_current_contract(soroban_sdk::vec![
            env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: data.token.clone(),
                    fn_name: soroban_sdk::Symbol::new(env, "transfer"),
                    args: soroban_sdk::vec![
                        env,
                        source.clone().into_val(env),
                        new_contract.clone().into_val(env),
                        data.amount.into_val(env),
                    ],
                },
                sub_invocations: soroban_sdk::vec![env],
            }),
        ]);
        let new_id: u64 = env.invoke_contract(
            new_contract,
            &soroban_sdk::Symbol::new(env, "import_from"),
            (source.clone(), data.clone()).into_val(env),
        );
        Self::sub_liability(env, &data.token, data.amount)?;
        env.storage()
            .persistent()
            .remove(&DataKey::Escrow(escrow_id));
        env.storage()
            .persistent()
            .set(&DataKey::Status(escrow_id), &EscrowStatus::Cancelled);
        env.events().publish(
            (symbol_short!("migrate"), escrow_id),
            (source, new_contract.clone(), new_id),
        );
        Ok(new_id)
    }
}
