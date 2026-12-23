//! Contract-level milestone escrows: `create_milestone_escrow`,
//! `release_milestone`, and `get_milestones` (issue #21, docs/adr/0016).

use crate::*;

#[contractimpl]
impl EscrowContract {
    /// Creates an escrow with a fixed milestone tranche schedule summing to
    /// `amount` (issue #21, docs/adr/0016).
    ///
    /// One escrow id, one deposit transaction, and one atomic schedule:
    /// `milestones` must be non-empty, have at most `MAX_MILESTONES` (16)
    /// entries, contain only strictly positive amounts, and sum exactly to
    /// `amount` (`InvalidMilestoneSchedule` otherwise). Validation runs
    /// before any auth prompt or token transfer.
    ///
    /// Deposit-path rules match `create_escrow` (emergency pause, token
    /// allowlist, `condition_ref` length, `refund_after`, `refund_to`,
    /// optional protocol fee, and `notify_payee`).
    #[allow(clippy::too_many_arguments)]
    pub fn create_milestone_escrow(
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
        milestones: Vec<i128>,
    ) -> Result<u64, Error> {
        if milestones.is_empty() || milestones.len() > MAX_MILESTONES {
            return Err(Error::InvalidMilestoneSchedule);
        }
        let mut sum: i128 = 0;
        let mut tranches: Vec<MilestoneTranche> = Vec::new(&env);
        for tranche_amount in milestones.iter() {
            if tranche_amount <= 0 {
                return Err(Error::InvalidMilestoneSchedule);
            }
            sum = sum
                .checked_add(tranche_amount)
                .ok_or(Error::InvalidMilestoneSchedule)?;
            tranches.push_back(MilestoneTranche {
                amount: tranche_amount,
                released: false,
            });
        }
        if sum != amount {
            return Err(Error::InvalidMilestoneSchedule);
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
            notify_payee,
            refund_to,
            fee_recipient,
            fee_bps,
        )?;
        env.storage()
            .persistent()
            .set(&DataKey::Milestones(id), &tranches);
        Self::extend_milestones_ttl(&env, id, refund_after);
        Ok(id)
    }

    /// Releases a single tranche (`index`, 0-based) of a milestone escrow to
    /// the stored `payee` (issue #21, docs/adr/0016).
    ///
    /// Out-of-order releases are allowed; each tranche can be released at most
    /// once (`MilestoneAlreadyReleased`). If other tranches remain unreleased,
    /// the escrow transitions to `EscrowStatus::PartiallyReleased` and
    /// `data.amount` is reduced by the released tranche. When the final
    /// unreleased tranche is released, the escrow transitions to terminal
    /// `EscrowStatus::Released`, its full record is reclaimed (ADR 0013), and
    /// the terminal `("ESCROW", "released", escrow_id)` event is published.
    ///
    /// Deliberately **not** gated by the emergency pause (docs/adr/0011):
    /// outbound paths must never trap already-escrowed funds.
    pub fn release_milestone(
        env: Env,
        escrow_id: u64,
        index: u32,
        caller: Address,
    ) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        caller.require_auth();

        let mut data = Self::load(&env, escrow_id)?;
        Self::check_single_caller(&data, &caller)?;
        Self::check_active(&data)?;
        if data
            .release_not_before
            .is_some_and(|release_time| env.ledger().timestamp() < release_time)
        {
            return Err(Error::ReleaseTooEarly);
        }
        if data.requires_acceptance && data.accepted_at.is_none() {
            return Err(Error::AcceptanceRequired);
        }

        let mut tranches: Vec<MilestoneTranche> = env
            .storage()
            .persistent()
            .get(&DataKey::Milestones(escrow_id))
            .ok_or(Error::NotMilestone)?;
        let mut tranche = tranches.get(index).ok_or(Error::InvalidMilestoneIndex)?;
        if tranche.released {
            return Err(Error::MilestoneAlreadyReleased);
        }
        if tranche.amount <= 0 || tranche.amount > data.amount {
            return Err(Error::Overflow);
        }

        let (fee, fee_recipient) = match (&data.fee_recipient, &data.fee_bps) {
            (Some(recipient), Some(bps)) => (
                Self::fee_amount(tranche.amount, *bps)?,
                Some(recipient.clone()),
            ),
            _ => (0, None),
        };
        let payout = tranche.amount.checked_sub(fee).ok_or(Error::InvalidFee)?;

        tranche.released = true;
        tranches.set(index, tranche.clone());
        let remaining = data
            .amount
            .checked_sub(tranche.amount)
            .ok_or(Error::Overflow)?;
        let any_unreleased = tranches.iter().any(|item| !item.released);
        if (any_unreleased && remaining <= 0) || (!any_unreleased && remaining != 0) {
            return Err(Error::Overflow);
        }

        // Effects before interactions (threat model T4): update state,
        // tranche flags, and token liability before any token transfer or
        // payee callback. Any transfer/callback error rolls back atomically.
        data.amount = remaining;
        Self::sub_liability(&env, &data.token, tranche.amount)?;
        env.storage()
            .persistent()
            .set(&DataKey::Milestones(escrow_id), &tranches);

        if any_unreleased {
            data.status = EscrowStatus::PartiallyReleased;
            Self::write_escrow(&env, escrow_id, &data);
            env.storage()
                .persistent()
                .set(&DataKey::Status(escrow_id), &data.status);
            Self::extend_escrow_ttl(&env, escrow_id, data.refund_after);
            Self::extend_milestones_ttl(&env, escrow_id, data.refund_after);
        } else {
            data.status = EscrowStatus::Released;
            env.storage()
                .persistent()
                .set(&DataKey::Status(escrow_id), &data.status);
            env.storage()
                .persistent()
                .remove(&DataKey::Escrow(escrow_id));
            env.storage().persistent().extend_ttl(
                &DataKey::Status(escrow_id),
                SETTLED_ESCROW_TTL_THRESHOLD,
                SETTLED_ESCROW_EXTEND_TO,
            );
            env.storage().persistent().extend_ttl(
                &DataKey::Milestones(escrow_id),
                SETTLED_ESCROW_TTL_THRESHOLD,
                SETTLED_ESCROW_EXTEND_TO,
            );
            let unique_key = DataKey::UniqueRef(data.payer.clone(), data.condition_ref.clone());
            if env.storage().persistent().get::<_, u64>(&unique_key) == Some(escrow_id) {
                env.storage().persistent().extend_ttl(
                    &unique_key,
                    SETTLED_ESCROW_TTL_THRESHOLD,
                    SETTLED_ESCROW_EXTEND_TO,
                );
            }
        }

        let token_client = token::Client::new(&env, &data.token);
        if let Some(recipient) = fee_recipient {
            if fee > 0 {
                let transfer =
                    token_client.try_transfer(&env.current_contract_address(), &recipient, &fee);
                if !matches!(transfer, Ok(Ok(()))) {
                    return Err(Error::Undeliverable);
                }
            }
        }
        if payout > 0 {
            let transfer =
                token_client.try_transfer(&env.current_contract_address(), &data.payee, &payout);
            if !matches!(transfer, Ok(Ok(()))) {
                return Err(Error::Undeliverable);
            }
        }
        if data.notify_payee {
            let args = (escrow_id, payout).into_val(&env);
            let callback = env.try_invoke_contract::<(), soroban_sdk::Error>(
                &data.payee,
                &soroban_sdk::Symbol::new(&env, "on_escrow_released"),
                args,
            );
            match callback {
                Ok(Ok(())) => {}
                _ => return Err(Error::CallbackFailed),
            }
        }

        MilestoneReleased {
            escrow_id,
            index,
            amount: tranche.amount,
            remaining,
        }
        .publish(&env);
        if !any_unreleased {
            Self::publish_state(&env, symbol_short!("released"), escrow_id, &data);
        }
        Ok(())
    }

    /// Read-only view of a milestone escrow's tranche schedule and release
    /// flags (issue #21, docs/adr/0016). Remains readable after settlement
    /// during the post-settlement audit window. Returns `NotFound` for unknown
    /// ids and `NotMilestone` for non-milestone escrows.
    pub fn get_milestones(env: Env, escrow_id: u64) -> Result<Vec<MilestoneTranche>, Error> {
        Self::extend_instance_ttl(&env);
        if Self::read_escrow(&env, escrow_id).is_none()
            && !env.storage().persistent().has(&DataKey::Status(escrow_id))
        {
            return Err(Error::NotFound);
        }
        env.storage()
            .persistent()
            .get(&DataKey::Milestones(escrow_id))
            .ok_or(Error::NotMilestone)
    }
}
