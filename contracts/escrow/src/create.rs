//! Escrow creation entry points and payee acceptance.
//!
//! `create_escrow_with_options` (issue #292) is the additive entry point for
//! any valid combination of the opt-in creation features; the legacy
//! entry points remain unchanged for existing callers.

use crate::internal::Funding;
use crate::*;

#[contractimpl]
impl EscrowContract {
    /// Creates an escrow that releases directly to up to eight unique
    /// recipients (shares positive, totalling 10,000 bps; rounding dust to
    /// the final recipient). Refunds use `refund_to`.
    pub fn create_split_escrow(
        env: Env,
        payer: Address,
        payees: Vec<PayeeShare>,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
    ) -> Result<u64, Error> {
        let primary_payee = payees.get(0).ok_or(Error::InvalidPayeeList)?.payee;
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_with_payees_inner(
            &env,
            payer,
            primary_payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            notify_payee,
            false,
            refund_to,
            None,
            fee_recipient,
            fee_bps,
            None,
            false,
            Some(payees),
            false,
            Funding::Transfer,
        )
    }

    pub fn create_escrow(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
    ) -> Result<u64, Error> {
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            notify_payee,
            false,
            refund_to,
            None,
            fee_recipient,
            fee_bps,
            None,
            false,
        )
    }

    /// Creates an escrow funded from `payer` via SEP-41 `transfer_from` under
    /// `payer`'s allowance to `spender` (issue #116). Requires `spender` auth
    /// only (`payer` does not sign). `spender` is recorded for transparency
    /// only and confers no release or refund rights. Refunds always go to
    /// `payer`: the payer signs nothing here, so there is no `refund_to`.
    pub fn create_escrow_from(
        env: Env,
        spender: Address,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
    ) -> Result<u64, Error> {
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_with_payees_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            notify_payee,
            false,
            None, // refund_to: always the payer
            None,
            fee_recipient,
            fee_bps,
            None,
            true,
            None,
            false,
            Funding::SpenderAllowance(spender),
        )
    }

    /// Creates an escrow with optional on-chain idempotency for the
    /// `(payer, condition_ref)` pair. When `unique_ref` is true, a duplicate
    /// returns `DuplicateConditionRef`; call `get_unique_escrow` to recover
    /// the original id. Existing `create_escrow` callers remain unchanged.
    pub fn create_escrow_with_uniqueness(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
        unique_ref: bool,
    ) -> Result<u64, Error> {
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_with_payees_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            notify_payee,
            false,
            refund_to,
            None,
            fee_recipient,
            fee_bps,
            None,
            false,
            None,
            unique_ref,
            Funding::Transfer,
        )
    }

    /// Creates an escrow from `EscrowOptions` (issue #292).
    pub fn create_escrow_with_options(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        opts: EscrowOptions,
    ) -> Result<u64, Error> {
        Self::create_escrow_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            opts.releasers,
            opts.threshold,
            opts.refund_after,
            opts.notify_payee,
            opts.requires_acceptance,
            opts.refund_to,
            opts.release_not_before,
            opts.fee_recipient,
            opts.fee_bps,
            None,
            false,
        )
    }

    /// Creates a single-releaser escrow with an optional earliest release time.
    /// Release is allowed at the configured timestamp. Accepts the same
    /// optional `fee_recipient`/`fee_bps` pair as `create_escrow`
    /// (docs/adr/0010).
    pub fn create_escrow_release_time(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
        release_not_before: Option<u64>,
        fee_recipient: Option<Address>,
        fee_bps: Option<u32>,
    ) -> Result<u64, Error> {
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            notify_payee,
            false,
            refund_to,
            release_not_before,
            fee_recipient,
            fee_bps,
            None,
            false,
        )
    }

    /// Creates an escrow with an opt-in payee acceptance gate. Existing
    /// integrations can keep using `create_escrow`, which defaults this off.
    pub fn create_escrow_with_acceptance(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        requires_acceptance: bool,
        refund_to: Option<Address>,
    ) -> Result<u64, Error> {
        let mut releasers = Vec::new(&env);
        releasers.push_back(releaser);
        Self::create_escrow_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            1,
            refund_after,
            false,
            requires_acceptance,
            refund_to,
            None,
            None,
            None,
            None,
            false,
        )
    }

    /// Records the payee's acceptance for an opted-in funded escrow.
    pub fn accept(env: Env, escrow_id: u64, payee: Address) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        payee.require_auth();
        let mut data = Self::load(&env, escrow_id)?;
        if data.payee != payee {
            return Err(Error::Unauthorized);
        }
        if data.status != EscrowStatus::Funded {
            return Err(Error::NotFunded);
        }
        if !data.requires_acceptance {
            return Err(Error::AcceptanceNotConfigured);
        }
        if data.accepted_at.is_some() {
            return Err(Error::AlreadyAccepted);
        }
        let accepted_at = env.ledger().timestamp();
        data.accepted_at = Some(accepted_at);
        Self::write_escrow(&env, escrow_id, &data);
        Self::extend_escrow_ttl(&env, escrow_id, data.refund_after);
        env.events()
            .publish((symbol_short!("accepted"), escrow_id), (payee, accepted_at));
        Ok(())
    }

    /// Same as `create_escrow`, with an immutable M-of-N `releasers` set and
    /// `threshold` (docs/adr/0007; 1..=10 unique releasers).
    pub fn create_escrow_with_releasers(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releasers: Vec<Address>,
        threshold: u32,
        refund_after: Option<u64>,
        notify_payee: bool,
        refund_to: Option<Address>,
    ) -> Result<u64, Error> {
        Self::create_escrow_inner(
            &env,
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releasers,
            threshold,
            refund_after,
            notify_payee,
            false,
            refund_to,
            None,
            None,
            None,
            None,
            false,
        )
    }

    /// Atomic batch version of `create_escrow` (at most `MAX_BATCH_SIZE`
    /// items; docs/adr/0012). `payer` authorizes once for the whole call.
    pub fn create_escrows(
        env: Env,
        payer: Address,
        items: Vec<CreateItem>,
    ) -> Result<Vec<u64>, Error> {
        if items.len() > MAX_BATCH_SIZE {
            return Err(Error::BatchTooLarge);
        }
        payer.require_auth();

        let mut ids: Vec<u64> = Vec::new(&env);
        for item in items.iter() {
            let mut releasers = Vec::new(&env);
            releasers.push_back(item.releaser.clone());
            let id = Self::create_escrow_inner(
                &env,
                payer.clone(),
                item.payee.clone(),
                item.token.clone(),
                item.amount,
                item.condition_ref.clone(),
                releasers,
                1,
                item.refund_after,
                false,
                false,
                None,
                None,
                None,
                None,
                None,
                true,
            )?;
            ids.push_back(id);
        }
        Ok(ids)
    }

    /// Creates a fixed-total escrow with a linear vesting schedule.
    pub fn create_streamed_escrow(
        env: Env,
        payer: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
        releaser: Address,
        refund_after: Option<u64>,
        schedule: VestingSchedule,
    ) -> Result<u64, Error> {
        if schedule.start >= schedule.end
            || schedule
                .cliff
                .is_some_and(|cliff| cliff < schedule.start || cliff > schedule.end)
        {
            return Err(Error::InvalidVestingSchedule);
        }
        let id = Self::create_escrow(
            env.clone(),
            payer,
            payee,
            token,
            amount,
            condition_ref,
            releaser,
            refund_after,
            false,
            None,
            None,
            None,
        )?;
        env.storage()
            .persistent()
            .set(&DataKey::Vesting(id), &schedule);
        env.storage()
            .persistent()
            .set(&DataKey::Withdrawn(id), &0_i128);
        env.storage()
            .persistent()
            .set(&DataKey::TotalAmount(id), &amount);
        Ok(id)
    }
}
