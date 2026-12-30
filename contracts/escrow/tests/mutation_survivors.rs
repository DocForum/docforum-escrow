//! Tests for the behaviours the nightly mutation run (cargo-mutants) showed
//! no test pinned down. Each test names the guarantee it protects; the
//! surviving mutant it kills is noted beside it.
//!
//! Most of them are boundaries (`>` vs `>=` on a documented maximum), exact
//! error codes, TTL extensions, and one recurring theme: a zero-amount leg of
//! a settlement must not be transferred at all, so an address that cannot
//! receive (a deauthorized SAC holder) never blocks a payout or refund that
//! sends it nothing.

#![allow(clippy::cast_possible_truncation)]

use docforum_escrow::{
    DataKey, Error, EscrowContract, EscrowContractClient, EscrowData, EscrowStatus,
    MilestoneTranche, PayeeShare, StoredEscrow, VestingSchedule, ESCROW_EXTEND_TO,
    ESCROW_GRACE_PERIOD_LEDGERS, MAX_CONDITION_REF_LEN, MAX_GET_ESCROWS, MAX_PAYEES,
};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype,
    testutils::{storage::Persistent as _, Address as _, Events as _, IssuerFlags, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    xdr::{ContractEventBody, ScVal},
    Address, Env, String, Vec,
};

struct Fixture<'a> {
    env: Env,
    client: EscrowContractClient<'a>,
    contract_id: Address,
    token_id: Address,
    token: TokenClient<'a>,
    asset: StellarAssetClient<'a>,
    payer: Address,
    payee: Address,
    releaser: Address,
}

/// A revocable SAC (so a holder can be deauthorized) and an escrow contract
/// with the given token allowlist.
fn setup<'a>(allowed: &[&Address]) -> Fixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let token_id = sac.address();
    let token = TokenClient::new(&env, &token_id);
    let asset = StellarAssetClient::new(&env, &token_id);

    let mut allowlist = Vec::<Address>::new(&env);
    for address in allowed {
        allowlist.push_back((*address).clone());
    }
    let contract_id = env.register(
        EscrowContract,
        (
            allowlist,
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let payer = Address::generate(&env);
    asset.mint(&payer, &1_000_000);
    Fixture {
        client,
        contract_id,
        token_id,
        token,
        asset,
        payer,
        payee: Address::generate(&env),
        releaser: Address::generate(&env),
        env,
    }
}

fn cref(env: &Env, text: &str) -> String {
    String::from_str(env, text)
}

impl Fixture<'_> {
    fn create(&self, payee: &Address, amount: i128, fee: Option<(&Address, u32)>) -> u64 {
        self.client.create_escrow(
            &self.payer,
            payee,
            &self.token_id,
            &amount,
            &cref(&self.env, "mutation-gap"),
            &self.releaser,
            &None,
            &false,
            &None,
            &fee.map(|(recipient, _)| recipient.clone()),
            &fee.map(|(_, bps)| bps),
        )
    }

    /// Burns escrow id 0 so the ids under test are non-zero: a mutant that
    /// returns `Some(0)` or a default `(0, 0)` must not match by accident.
    fn burn_id_zero(&self) {
        let id = self.create(&self.payee, 1, None);
        assert_eq!(id, 0);
    }

    fn schedule(&self, start: u64, end: u64, cliff: Option<u64>) -> Result<u64, Error> {
        self.client
            .try_create_streamed_escrow(
                &self.payer,
                &self.payee,
                &self.token_id,
                &1_000,
                &cref(&self.env, "stream"),
                &self.releaser,
                &None,
                &VestingSchedule { start, end, cliff },
            )
            .map(|ok| ok.unwrap())
            .map_err(|err| err.unwrap())
    }
}

// ── Streamed escrows: the cliff may sit on either end of the schedule ────────

#[test]
fn streamed_cliff_on_schedule_start_or_end_is_accepted() {
    // Kills create.rs `cliff < start` -> `<=` and `cliff > end` -> `>=`/`==`.
    let f = setup(&[]);
    assert!(f.schedule(2_000, 3_000, Some(2_000)).is_ok());
    assert!(f.schedule(2_000, 3_000, Some(3_000)).is_ok());
}

#[test]
fn streamed_cliff_outside_schedule_is_rejected() {
    let f = setup(&[]);
    assert_eq!(
        f.schedule(2_000, 3_000, Some(3_001)),
        Err(Error::InvalidVestingSchedule)
    );
    assert_eq!(
        f.schedule(2_000, 3_000, Some(1_999)),
        Err(Error::InvalidVestingSchedule)
    );
}

// ── Documented maximums are inclusive ────────────────────────────────────────

#[test]
fn split_escrow_accepts_exactly_max_payees() {
    // Kills internal.rs `payees.len() > MAX_PAYEES` -> `>=`.
    let f = setup(&[]);
    let mut payees = Vec::new(&f.env);
    for _ in 0..MAX_PAYEES {
        payees.push_back(PayeeShare {
            payee: Address::generate(&f.env),
            basis_points: 10_000 / MAX_PAYEES,
        });
    }
    let id = f.client.create_split_escrow(
        &f.payer,
        &payees,
        &f.token_id,
        &800,
        &cref(&f.env, "max-payees"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(f.client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn get_escrows_accepts_exactly_max_ids_and_rejects_one_more() {
    // Kills queries.rs `ids.len() > MAX_GET_ESCROWS` -> `>=`.
    let f = setup(&[]);
    let mut ids = Vec::new(&f.env);
    for id in 0..u64::from(MAX_GET_ESCROWS) {
        ids.push_back(id);
    }
    assert_eq!(f.client.get_escrows(&ids).len(), MAX_GET_ESCROWS);
    ids.push_back(u64::from(MAX_GET_ESCROWS));
    assert!(matches!(
        f.client.try_get_escrows(&ids),
        Err(Ok(Error::BatchTooLarge))
    ));
}

// ── Recurring schedules ──────────────────────────────────────────────────────

fn create_schedule(f: &Fixture<'_>, token: &Address, condition_ref: &String) -> Result<u64, Error> {
    f.client
        .try_create_schedule(
            &f.payer,
            &f.payee,
            token,
            &100,
            condition_ref,
            &f.releaser,
            &None,
            &86_400,
            &3,
            &2_000,
        )
        .map(|ok| ok.unwrap())
        .map_err(|err| err.unwrap())
}

#[test]
fn create_schedule_accepts_a_condition_ref_of_exactly_the_max_length() {
    // Kills recurring.rs `condition_ref.len() > MAX_CONDITION_REF_LEN` -> `>=`.
    let f = setup(&[]);
    let longest = "r".repeat(MAX_CONDITION_REF_LEN as usize);
    assert!(create_schedule(&f, &f.token_id.clone(), &cref(&f.env, &longest)).is_ok());
    let too_long = "r".repeat(MAX_CONDITION_REF_LEN as usize + 1);
    assert_eq!(
        create_schedule(&f, &f.token_id.clone(), &cref(&f.env, &too_long)),
        Err(Error::ConditionRefTooLong)
    );
}

#[test]
fn create_schedule_enforces_the_token_allowlist() {
    // Kills recurring.rs `delete !` in `!allowed_tokens.is_empty()`: with a
    // non-empty allowlist the mutant lets any token through.
    let f = setup(&[]);
    // Re-register with an allowlist that holds only this fixture's token.
    let mut allowlist = Vec::new(&f.env);
    allowlist.push_back(f.token_id.clone());
    let restricted_id = f.env.register(
        EscrowContract,
        (
            allowlist,
            Address::generate(&f.env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&f.env),
        ),
    );
    let restricted = EscrowContractClient::new(&f.env, &restricted_id);

    let other_token = f
        .env
        .register_stellar_asset_contract_v2(Address::generate(&f.env))
        .address();
    let try_with = |token: &Address| {
        restricted.try_create_schedule(
            &f.payer,
            &f.payee,
            token,
            &100,
            &cref(&f.env, "allowlist"),
            &f.releaser,
            &None,
            &86_400,
            &3,
            &2_000,
        )
    };
    assert_eq!(try_with(&other_token), Err(Ok(Error::DisallowedToken)));
    assert!(try_with(&f.token_id).is_ok());
}

#[test]
fn create_schedule_extends_the_schedule_ttl() {
    // Kills recurring.rs `extend_schedule_ttl` -> `()`.
    let f = setup(&[]);
    let id = create_schedule(&f, &f.token_id.clone(), &cref(&f.env, "ttl")).unwrap();
    f.env.as_contract(&f.contract_id, || {
        let expected = ESCROW_EXTEND_TO.min(f.env.storage().max_ttl());
        let ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::RecurringSchedule(id));
        assert!(
            ttl >= expected - 1,
            "schedule TTL {ttl} should be extended to {expected}"
        );
    });
}

// ── Pooled rounds ────────────────────────────────────────────────────────────

#[test]
fn close_failed_round_is_refused_before_the_deadline_and_allowed_after() {
    // Kills pooled.rs `timestamp < funding_deadline` -> `>`.
    let f = setup(&[]);
    let id = f.client.create_pooled_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &500,
        &cref(&f.env, "pooled"),
        &f.releaser,
        &5_000,
    );
    assert_eq!(
        f.client.try_close_failed_round(&id),
        Err(Ok(Error::RefundNotOpen))
    );
    f.env.ledger().set_timestamp(5_001);
    f.client.close_failed_round(&id);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
}

// ── Queries ──────────────────────────────────────────────────────────────────

#[test]
fn get_unique_escrow_is_none_for_an_unknown_pair_and_the_real_id_otherwise() {
    // Kills queries.rs `get_unique_escrow` -> `Some(0)`.
    let f = setup(&[]);
    f.burn_id_zero();
    let condition_ref = cref(&f.env, "unique-query");
    assert_eq!(f.client.get_unique_escrow(&f.payer, &condition_ref), None);
    let id = f.client.create_escrow_with_uniqueness(
        &f.payer,
        &f.payee,
        &f.token_id,
        &10,
        &condition_ref,
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    assert_ne!(id, 0);
    assert_eq!(
        f.client.get_unique_escrow(&f.payer, &condition_ref),
        Some(id)
    );
}

#[test]
fn get_vesting_on_an_unknown_id_is_not_found() {
    // Kills vesting.rs guard `has(Status(id))` -> `true` (would answer NotStreamed).
    let f = setup(&[]);
    assert_eq!(f.client.try_get_vesting(&42), Err(Ok(Error::NotFound)));
}

#[test]
fn unique_ref_ttl_is_sized_to_the_refund_deadline() {
    // Kills storage.rs `extend_unique_ref_ttl` -> `()` and `seconds / 5` -> `%`/`*`.
    let f = setup(&[]);
    let deadline_seconds = 250 * 86_400u64;
    let condition_ref = cref(&f.env, "unique-ttl");
    f.client.create_escrow_with_uniqueness(
        &f.payer,
        &f.payee,
        &f.token_id,
        &10,
        &condition_ref,
        &f.releaser,
        &Some(1_000 + deadline_seconds),
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    let expected = (deadline_seconds / 5) as u32 + ESCROW_GRACE_PERIOD_LEDGERS;
    f.env.as_contract(&f.contract_id, || {
        let ttl = f
            .env
            .storage()
            .persistent()
            .get_ttl(&DataKey::UniqueRef(f.payer.clone(), condition_ref.clone()));
        assert!(
            ttl >= expected - 1 && ttl <= expected + 1,
            "unique-ref TTL {ttl} should be deadline + grace ({expected})"
        );
    });
}

// ── Zero-amount legs are never transferred ───────────────────────────────────

#[test]
fn refund_succeeds_while_the_payee_is_deauthorized() {
    // A refund pays the payee nothing, so a payee who cannot receive must not
    // be able to block it. Kills internal.rs settle_full `payout > 0` -> `>=`.
    let f = setup(&[]);
    let id = f.create(&f.payee, 300, None);
    f.asset.set_authorized(&f.payee, &false);
    f.client.refund(&id, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
    assert_eq!(f.token.balance(&f.payer), 1_000_000);
}

#[test]
fn split_release_skips_a_zero_share_owed_to_a_deauthorized_payee() {
    // 1 unit split 50/50: the first share floors to 0. Kills internal.rs
    // split loop `amount > 0` -> `>=`.
    let f = setup(&[]);
    let first = Address::generate(&f.env);
    let second = Address::generate(&f.env);
    let mut payees = Vec::new(&f.env);
    payees.push_back(PayeeShare {
        payee: first.clone(),
        basis_points: 5_000,
    });
    payees.push_back(PayeeShare {
        payee: second.clone(),
        basis_points: 5_000,
    });
    let id = f.client.create_split_escrow(
        &f.payer,
        &payees,
        &f.token_id,
        &1,
        &cref(&f.env, "zero-share"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    f.asset.set_authorized(&first, &false);
    f.client.release(&id, &f.releaser);
    assert_eq!(f.token.balance(&first), 0);
    assert_eq!(f.token.balance(&second), 1);
}

#[test]
fn settle_rejects_out_of_range_amounts_with_invalid_settlement_amount() {
    // Kills settle.rs `payee_amount < 0 || payee_amount > amount` -> `&&`.
    let f = setup(&[]);
    let id = f.create(&f.payee, 300, None);
    assert_eq!(
        f.client.try_settle(&id, &f.releaser, &-1),
        Err(Ok(Error::InvalidSettlementAmount))
    );
    assert_eq!(
        f.client.try_settle(&id, &f.releaser, &301),
        Err(Ok(Error::InvalidSettlementAmount))
    );
    assert_eq!(f.client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn settle_zero_refunds_in_full_despite_a_deauthorized_payee_and_fee_recipient() {
    // settle(0) is a refund: no fee and no payee leg. Kills settle.rs
    // `fee > 0` -> `>=` and `payee_amount > 0` -> `>=`.
    let f = setup(&[]);
    let fee_recipient = Address::generate(&f.env);
    let id = f.create(&f.payee, 300, Some((&fee_recipient, 100)));
    f.asset.set_authorized(&f.payee, &false);
    f.asset.set_authorized(&fee_recipient, &false);
    f.client.settle(&id, &f.releaser, &0);
    assert_eq!(f.token.balance(&f.payer), 1_000_000);
    assert_eq!(f.token.balance(&fee_recipient), 0);
}

#[test]
fn settle_in_full_pays_the_payee_despite_a_deauthorized_refund_destination() {
    // settle(amount) has no refund leg. Kills settle.rs `payer_amount > 0` -> `>=`.
    let f = setup(&[]);
    let id = f.create(&f.payee, 300, None);
    f.asset.set_authorized(&f.payer, &false);
    f.client.settle(&id, &f.releaser, &300);
    assert_eq!(f.token.balance(&f.payee), 300);
}

// ── Settlement callback to an opted-in contract payee ────────────────────────

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum HookError {
    Rejected = 1,
}

#[contracttype]
#[derive(Clone)]
enum HookKey {
    Reject,
    Last,
}

#[contract]
struct SettleHook;

#[contractimpl]
impl SettleHook {
    pub fn reject(env: Env, reject: bool) {
        env.storage().instance().set(&HookKey::Reject, &reject);
    }

    pub fn last(env: Env) -> (u64, i128) {
        env.storage()
            .instance()
            .get(&HookKey::Last)
            .unwrap_or((0, 0))
    }

    pub fn on_escrow_released(env: Env, escrow_id: u64, amount: i128) -> Result<(), HookError> {
        if env
            .storage()
            .instance()
            .get(&HookKey::Reject)
            .unwrap_or(false)
        {
            return Err(HookError::Rejected);
        }
        env.storage()
            .instance()
            .set(&HookKey::Last, &(escrow_id, amount));
        Ok(())
    }
}

fn create_notified(f: &Fixture<'_>, hook: &Address) -> u64 {
    f.client.create_escrow(
        &f.payer,
        hook,
        &f.token_id,
        &300,
        &cref(&f.env, "notify"),
        &f.releaser,
        &None,
        &true,
        &None,
        &None,
        &None,
    )
}

#[test]
fn settle_notifies_an_opted_in_payee_with_its_share() {
    // Kills settle.rs `notify && payee_amount > 0` -> `==`/`<`, and deleting
    // the callback's `Ok(Ok(()))` arm (a successful callback must not fail).
    let f = setup(&[]);
    f.burn_id_zero();
    let hook_id = f.env.register(SettleHook, ());
    let hook = SettleHookClient::new(&f.env, &hook_id);
    let id = create_notified(&f, &hook_id);
    f.client.settle(&id, &f.releaser, &120);
    assert_eq!(hook.last(), (id, 120));
    assert_eq!(f.token.balance(&hook_id), 120);
}

#[test]
fn settle_zero_does_not_call_the_payee() {
    // A payee that receives nothing is not notified, so a rejecting hook
    // cannot block a refund. Kills settle.rs `payee_amount > 0` -> `>=`.
    let f = setup(&[]);
    let hook_id = f.env.register(SettleHook, ());
    let hook = SettleHookClient::new(&f.env, &hook_id);
    hook.reject(&true);
    let id = create_notified(&f, &hook_id);
    f.client.settle(&id, &f.releaser, &0);
    assert_eq!(f.token.balance(&f.payer), 1_000_000);
}

// --- Milestone escrows (issue #21) and `create_escrow_from` (issue #116) ---
//
// No public entry point can create a milestone escrow with a release time, a
// pending acceptance or an inconsistent schedule, so those guards are only
// reachable through a record written by another build. The tests below write
// such a record directly, to prove that the guards hold if one ever exists.

fn create_milestones(
    f: &Fixture<'_>,
    payee: &Address,
    amounts: &[i128],
    fee: Option<(&Address, u32)>,
    refund_after: Option<u64>,
    notify_payee: bool,
) -> u64 {
    let mut schedule = Vec::new(&f.env);
    for amount in amounts {
        schedule.push_back(*amount);
    }
    f.client.create_milestone_escrow(
        &f.payer,
        payee,
        &f.token_id,
        &amounts.iter().sum(),
        &cref(&f.env, "milestones"),
        &f.releaser,
        &refund_after,
        &notify_payee,
        &None,
        &fee.map(|(recipient, _)| recipient.clone()),
        &fee.map(|(_, bps)| bps),
        &schedule,
    )
}

/// Rewrites an escrow's stored record in place.
fn edit_record(f: &Fixture<'_>, id: u64, edit: impl FnOnce(&mut EscrowData)) {
    let mut data = f.client.get_escrow(&id);
    edit(&mut data);
    f.env.as_contract(&f.contract_id, || {
        f.env
            .storage()
            .persistent()
            .set(&DataKey::Escrow(id), &StoredEscrow::V2(data));
    });
}

/// Rewrites the first tranche's amount, leaving the escrow's own amount alone.
fn edit_first_tranche(f: &Fixture<'_>, id: u64, amount: i128) {
    let mut tranches = f.client.get_milestones(&id);
    tranches.set(
        0,
        MilestoneTranche {
            amount,
            released: false,
        },
    );
    f.env.as_contract(&f.contract_id, || {
        f.env
            .storage()
            .persistent()
            .set(&DataKey::Milestones(id), &tranches);
    });
}

#[test]
fn a_milestone_cannot_be_released_before_the_release_time() {
    // Kills milestones.rs `timestamp() < release_time` -> `==`, `>`, `<=`.
    let f = setup(&[]);
    let id = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
    edit_record(&f, id, |data| data.release_not_before = Some(5_000));

    f.env.ledger().set_timestamp(4_999);
    assert_eq!(
        f.client.try_release_milestone(&id, &0, &f.releaser),
        Err(Ok(Error::ReleaseTooEarly))
    );
    assert_eq!(f.token.balance(&f.payee), 0);

    // The release time itself is allowed, and so is any later time.
    f.env.ledger().set_timestamp(5_000);
    f.client.release_milestone(&id, &0, &f.releaser);
    f.env.ledger().set_timestamp(5_001);
    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 500);
}

#[test]
fn a_milestone_cannot_be_released_before_a_required_acceptance() {
    let f = setup(&[]);
    let id = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
    edit_record(&f, id, |data| {
        data.requires_acceptance = true;
        data.accepted_at = None;
    });
    assert_eq!(
        f.client.try_release_milestone(&id, &0, &f.releaser),
        Err(Ok(Error::AcceptanceRequired))
    );
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn a_stored_record_with_a_terminal_status_can_never_pay_out() {
    // Settlement removes the record, so `load` normally answers first. A
    // record that is still stored must be refused on its status alone.
    // Kills internal.rs `check_active` -> `Ok(())`.
    for status in [
        EscrowStatus::Released,
        EscrowStatus::Refunded,
        EscrowStatus::Cancelled,
    ] {
        let f = setup(&[]);
        let plain = f.create(&f.payee, 400, None);
        let staged = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
        for id in [plain, staged] {
            edit_record(&f, id, |data| data.status = status.clone());
            assert_eq!(
                f.client.try_release(&id, &f.releaser),
                Err(Ok(Error::NotFunded))
            );
            assert_eq!(
                f.client.try_refund(&id, &f.releaser),
                Err(Ok(Error::NotFunded))
            );
        }
        assert_eq!(
            f.client.try_release_milestone(&staged, &0, &f.releaser),
            Err(Ok(Error::NotFunded))
        );
        assert_eq!(f.token.balance(&f.payee), 0);
        assert_eq!(f.token.balance(&f.contract_id), 900);
    }
}

#[test]
fn a_milestone_with_an_impossible_amount_is_refused() {
    // Kills milestones.rs `amount <= 0 || amount > data.amount` -> `&&`.
    for amount in [0, -1, 501] {
        let f = setup(&[]);
        let id = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
        edit_first_tranche(&f, id, amount);
        assert_eq!(
            f.client.try_release_milestone(&id, &0, &f.releaser),
            Err(Ok(Error::Overflow))
        );
        assert_eq!(f.token.balance(&f.contract_id), 500);
        assert_eq!(f.client.solvency(&f.token_id), (500, 500));
    }
}

#[test]
fn a_milestone_schedule_that_does_not_add_up_is_refused() {
    // Kills milestones.rs `(..) || (..)` -> `&&` in the remainder check.
    // Too small a final tranche would strand funds in a closed escrow.
    let f = setup(&[]);
    let id = create_milestones(&f, &f.payee, &[500], None, None, false);
    edit_first_tranche(&f, id, 200);
    assert_eq!(
        f.client.try_release_milestone(&id, &0, &f.releaser),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(f.token.balance(&f.contract_id), 500);

    // Too large a tranche would leave nothing for the ones still unreleased.
    let f = setup(&[]);
    let id = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
    edit_first_tranche(&f, id, 500);
    assert_eq!(
        f.client.try_release_milestone(&id, &0, &f.releaser),
        Err(Ok(Error::Overflow))
    );
    assert_eq!(f.token.balance(&f.contract_id), 500);
}

#[test]
fn a_milestone_fee_that_rounds_to_zero_is_not_transferred() {
    // Kills milestones.rs `fee > 0` -> `>=`: 1 % of 50 floors to 0, so a fee
    // recipient that cannot receive must not block the payee.
    let f = setup(&[]);
    let recipient = Address::generate(&f.env);
    f.asset.set_authorized(&recipient, &false);
    let id = create_milestones(
        &f,
        &f.payee,
        &[50, 60],
        Some((&recipient, 100)),
        None,
        false,
    );
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 50);
    assert_eq!(f.token.balance(&recipient), 0);
}

#[test]
fn a_milestone_payout_of_zero_is_not_transferred() {
    // Kills milestones.rs `payout > 0` -> `>=`. Creation caps the fee at
    // 10 %, so only a stored 100 % fee leaves the payee with nothing.
    let f = setup(&[]);
    let recipient = Address::generate(&f.env);
    let id = create_milestones(
        &f,
        &f.payee,
        &[200, 300],
        Some((&recipient, 100)),
        None,
        false,
    );
    edit_record(&f, id, |data| data.fee_bps = Some(10_000));
    f.asset.set_authorized(&f.payee, &false);
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&recipient), 200);
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn each_milestone_release_notifies_an_opted_in_payee_with_its_net_payout() {
    // Kills milestones.rs deleting the callback's `Ok(Ok(()))` arm.
    let f = setup(&[]);
    f.burn_id_zero();
    let hook_id = f.env.register(SettleHook, ());
    let hook = SettleHookClient::new(&f.env, &hook_id);
    let recipient = Address::generate(&f.env);
    let id = create_milestones(
        &f,
        &hook_id,
        &[200, 300],
        Some((&recipient, 1_000)),
        None,
        true,
    );
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(hook.last(), (id, 180));

    // A rejecting payee reverts the whole release.
    hook.reject(&true);
    assert_eq!(
        f.client.try_release_milestone(&id, &1, &f.releaser),
        Err(Ok(Error::CallbackFailed))
    );
    assert_eq!(f.token.balance(&hook_id), 180);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);

    hook.reject(&false);
    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(hook.last(), (id, 270));
}

/// The action of each `("ESCROW", action, id)` state event the escrow contract
/// published in the last invocation.
fn state_event_actions(f: &Fixture<'_>) -> std::vec::Vec<std::string::String> {
    let is_escrow =
        |topic: &ScVal| matches!(topic, ScVal::Symbol(name) if name.0.as_slice() == b"ESCROW");
    f.env
        .events()
        .all()
        .filter_by_contract(&f.contract_id)
        .events()
        .iter()
        .filter_map(|event| {
            let ContractEventBody::V0(body) = &event.body;
            match body.topics.as_slice() {
                [first, ScVal::Symbol(action), ..] if is_escrow(first) => {
                    Some(action.0.to_utf8_string_lossy())
                }
                _ => None,
            }
        })
        .collect()
}

#[test]
fn only_the_final_milestone_announces_the_escrow_as_released() {
    // Kills milestones.rs `if !any_unreleased` -> `if any_unreleased` around
    // the terminal event: an indexer must not see a part-paid escrow as done.
    let f = setup(&[]);
    let id = create_milestones(&f, &f.payee, &[200, 300], None, None, false);
    f.client.release_milestone(&id, &0, &f.releaser);
    assert!(state_event_actions(&f).is_empty());
    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(state_event_actions(&f), ["released"]);
}

#[test]
fn milestone_schedule_ttl_covers_a_far_refund_deadline() {
    // Kills storage.rs `extend_milestones_ttl` -> `()` and its
    // `seconds / 5` -> `%`, `*`. 20 000 000 s is 4 000 000 ledgers, past the
    // 180-day floor and short of the network maximum.
    let f = setup(&[]);
    let seconds = 20_000_000_u64;
    let id = create_milestones(
        &f,
        &f.payee,
        &[200, 300],
        None,
        Some(1_000 + seconds),
        false,
    );
    let expected = 4_000_000 + ESCROW_GRACE_PERIOD_LEDGERS;
    assert!(expected > ESCROW_EXTEND_TO);
    let ttl = f.env.as_contract(&f.contract_id, || {
        f.env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Milestones(id))
    });
    assert_eq!(ttl, expected);
}

#[test]
fn create_escrow_from_needs_the_consent_of_a_notified_payee() {
    // Kills internal.rs `&payee != spender` -> `==`: an opted-in payee must
    // authorize, unless it is the spender, who has authorized already.
    let f = setup(&[]);
    let spender = Address::generate(&f.env);
    f.token.approve(&f.payer, &spender, &1_000, &1_000);
    for payee in [&f.payee, &spender] {
        f.client.create_escrow_from(
            &spender,
            &f.payer,
            payee,
            &f.token_id,
            &100,
            &cref(&f.env, "from-notify"),
            &f.releaser,
            &None,
            &true,
            &None,
            &None,
        );
        let signers = f.env.auths();
        assert!(signers.iter().any(|(address, _)| address == &spender));
        assert!(signers.iter().any(|(address, _)| address == payee));
        assert!(!signers.iter().any(|(address, _)| address == &f.payer));
    }
}
