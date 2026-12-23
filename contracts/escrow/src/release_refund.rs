//! `release`, `refund`, `cancel`, quorum variants and `settle_many`.

use crate::*;

#[contractimpl]
impl EscrowContract {
    /// Moves the escrowed `amount` to `payee`. Only the escrow's releaser
    /// may call this — the contract enforces WHO, never WHY (ADR 0001). On
    /// an M-of-N escrow this single-caller path is only allowed when the
    /// threshold is 1; otherwise use `release_with_approvals`.
    ///
    /// Deliberately **not** gated by `refund_after` (docs/adr/0004): after
    /// the deadline the releaser can still release, racing any timeout
    /// refund — whoever lands first wins and the other fails `NotFunded`.
    ///
    /// Also deliberately **not** gated by the emergency pause
    /// (docs/adr/0011): funds must always be able to leave an existing
    /// escrow, whatever state new deposits are in.
    /// If the escrow was created with a fee (docs/adr/0010), the fee comes
    /// off the top — `⌊amount × fee_bps ÷ 10 000⌋` goes to `fee_recipient`,
    /// the exact remainder to `payee`, so the two transfers always sum to
    /// the escrowed `amount`. No fee is ever taken on `refund`.
    pub fn release(env: Env, escrow_id: u64, caller: Address) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        caller.require_auth();

        let mut data = Self::release_checks(&env, escrow_id, &caller)?;
        Self::settle_full(&env, escrow_id, &mut data, EscrowStatus::Released)
    }

    /// Moves the escrowed `amount` to `payee` on behalf of an M-of-N
    /// releaser set (docs/adr/0007). Every address in `approvers` must be a
    /// releaser, appear at most once, and authorize this exact invocation;
    /// at least `threshold` distinct approvers are required. Approvals are
    /// not stored between calls, so there is nothing to clear on settlement
    /// and no approval to replay — a settled escrow fails `NotFunded`.
    pub fn release_with_approvals(
        env: Env,
        escrow_id: u64,
        approvers: Vec<Address>,
    ) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        let mut data = Self::load(&env, escrow_id)?;
        Self::check_approvals(&env, &data, &approvers)?;
        Self::check_funded(&data)?;
        Self::check_pooled_fully_funded(&env, escrow_id, &data)?;

        Self::settle_full(&env, escrow_id, &mut data, EscrowStatus::Released)
    }

    /// Settles many escrows in one transaction (issue #29, docs/adr/0012).
    /// Each op is checked like the single-escrow entry point it mirrors.
    /// `caller` authorizes the batch once; per-op authority comes only from
    /// each escrow's stored releaser set. Returns one result per input op:
    /// `Err(e)` means the op was rejected before any state change. A failure
    /// after effects began (token transfer or payee callback) reverts the
    /// whole batch. `ops.len() <= MAX_SETTLE_OPS` (`BatchTooLarge`). Not
    /// gated by the pause: both ops are outbound (docs/adr/0011).
    pub fn settle_many(
        env: Env,
        caller: Address,
        ops: Vec<(u64, SettleAction)>,
    ) -> Result<Vec<Result<(), Error>>, Error> {
        Self::extend_instance_ttl(&env);
        if ops.len() > MAX_SETTLE_OPS {
            return Err(Error::BatchTooLarge);
        }
        caller.require_auth();

        let mut results: Vec<Result<(), Error>> = Vec::new(&env);
        for (escrow_id, action) in ops.iter() {
            results.push_back(Self::settle_one(&env, escrow_id, &caller, action));
        }
        Ok(results)
    }

    /// Returns the escrowed `amount` to the stored `refund_to` while `Funded`.
    /// Callers: the escrow's releaser (always), anyone after `refund_after`
    /// (docs/adr/0004), or the stored payee for a voluntary refund
    /// (`PayeeRefunded`, ADR 0010). M-of-N release requires threshold 1;
    /// otherwise use `refund_with_approvals`. Not gated by the pause
    /// (docs/adr/0011), and no protocol fee is taken (docs/adr/0010).
    pub fn refund(env: Env, escrow_id: u64, caller: Address) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        caller.require_auth();

        let (mut data, payee_initiated) = Self::refund_checks_for_caller(&env, escrow_id, &caller)?;
        Self::settle_full(&env, escrow_id, &mut data, EscrowStatus::Refunded)?;
        if payee_initiated {
            PayeeRefunded {
                escrow_id,
                payer: data.payer,
                payee: data.payee,
                amount: data.amount,
            }
            .publish(&env);
        }
        Ok(())
    }

    /// Lets the payer take the funds back **before the payee accepts**
    /// (docs/adr/0010): returns the escrowed `amount` to `refund_to` (the
    /// `payer` unless a sponsor destination was fixed at creation, ADR
    /// 0009) and marks the escrow `Cancelled`. Allowed only while **all**
    /// hold:
    ///
    /// - `payer` is the escrow's stored payer and authorizes the call;
    /// - the escrow is still `Funded` (`NotFunded` otherwise — never after
    ///   a release, refund or earlier cancel);
    /// - it was created with `requires_acceptance`
    ///   (`AcceptanceNotConfigured` otherwise — without the gate there is
    ///   no acceptance step to race, so no cancel window exists);
    /// - the payee has not accepted (`AlreadyAccepted` otherwise).
    ///
    /// The destination is read from storage, so invariant I1 is unchanged.
    /// Payees: do not rely on a `requires_acceptance` escrow until you
    /// have called `accept`. `accept` and `cancel` race on one ledger
    /// state: whichever lands first wins and the other fails.
    pub fn cancel(env: Env, escrow_id: u64, payer: Address) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        payer.require_auth();

        let mut data = Self::load(&env, escrow_id)?;
        // Pooled escrows have no acceptance gate to race and no push
        // refund path at all (docs/adr/0011) — contributors pull their
        // own funds after a missed funding deadline.
        Self::reject_pooled(&env, escrow_id)?;
        if payer != data.payer {
            return Err(Error::Unauthorized);
        }
        Self::check_funded(&data)?;
        if !data.requires_acceptance {
            return Err(Error::AcceptanceNotConfigured);
        }
        if data.accepted_at.is_some() {
            return Err(Error::AlreadyAccepted);
        }

        Self::settle_full(&env, escrow_id, &mut data, EscrowStatus::Cancelled)
    }

    /// Returns the escrowed `amount` to `refund_to` on behalf of an M-of-N
    /// releaser set (docs/adr/0007). Same approval rules as
    /// `release_with_approvals`. The timeout refund path in `refund` stays
    /// available as well: once `refund_after` passes, anyone can return the
    /// funds to the payer without approvals.
    pub fn refund_with_approvals(
        env: Env,
        escrow_id: u64,
        approvers: Vec<Address>,
    ) -> Result<(), Error> {
        Self::extend_instance_ttl(&env);
        let mut data = Self::load(&env, escrow_id)?;
        // See `refund`: pooled escrows never push refunds (docs/adr/0011).
        Self::reject_pooled(&env, escrow_id)?;
        Self::check_approvals(&env, &data, &approvers)?;
        Self::check_funded(&data)?;

        Self::settle_full(&env, escrow_id, &mut data, EscrowStatus::Refunded)
    }
}
