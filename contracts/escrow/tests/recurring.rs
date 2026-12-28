// Phase E5 tests — recurring escrows funded through token allowances
// (issue #115, ADR 0015). Per AGENTS.md hard rule 2: contract logic
// changes need tests here before merge.

use docforum_escrow::{
    DataKey, Error, EscrowContract, EscrowContractClient, EscrowStatus, ESCROW_EXTEND_TO,
    MAX_GET_SCHEDULES,
};
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String, Vec,
};

#[path = "common/auth.rs"]
mod auth;

const AMOUNT: i128 = 100;
const PERIOD: u64 = 1_000;
const TOTAL_PERIODS: u32 = 3;
const FIRST_DUE: u64 = 10_000;

fn setup<'a>(env: &Env) -> (Address, TokenClient<'a>, StellarAssetClient<'a>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &contract_id.address());
    let asset = StellarAssetClient::new(env, &contract_id.address());
    (contract_id.address(), token, asset)
}

fn deploy(env: &Env) -> Address {
    env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    )
}

fn create_schedule(
    client: &EscrowContractClient,
    env: &Env,
    payer: &Address,
    payee: &Address,
    token: &Address,
    releaser: &Address,
) -> u64 {
    client.create_schedule(
        payer,
        payee,
        token,
        &AMOUNT,
        &String::from_str(env, "subscription-1"),
        releaser,
        &None,
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    )
}

#[test]
fn create_schedule_stores_the_schedule() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);

    assert_eq!(schedule_id, 0);
    let schedule = client.get_schedule(&schedule_id);
    assert_eq!(schedule.payer, payer);
    assert_eq!(schedule.payee, payee);
    assert_eq!(schedule.token, token_id);
    assert_eq!(schedule.amount, AMOUNT);
    assert_eq!(schedule.period_seconds, PERIOD);
    assert_eq!(schedule.total_periods, TOTAL_PERIODS);
    assert_eq!(schedule.periods_funded, 0);
    assert_eq!(schedule.next_due, FIRST_DUE);
    assert!(!schedule.cancelled);
    assert!(client.try_get_schedule(&999).is_err());
}

#[test]
fn next_schedule_id_tracks_schedule_creations() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(client.next_schedule_id(), 0);
    for expected in 0..3u64 {
        assert_eq!(
            create_schedule(&client, &env, &payer, &payee, &token_id, &releaser),
            expected
        );
        assert_eq!(client.next_schedule_id(), expected + 1);
    }
}

#[test]
fn get_schedules_returns_records_and_none_for_unknown_ids() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    let first = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    let second = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "subscription-2"),
        &releaser,
        &None,
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    );

    let records = client.get_schedules(&soroban_sdk::vec![&env, first, 999, second]);
    assert_eq!(records.len(), 3);
    assert_eq!(records.get(0).unwrap().unwrap().payer, payer);
    assert!(records.get(1).unwrap().is_none());
    assert_eq!(
        records.get(2).unwrap().unwrap().condition_ref,
        String::from_str(&env, "subscription-2")
    );
}

#[test]
fn get_schedules_accepts_the_cap_and_rejects_one_more() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    let mut ids = Vec::new(&env);
    for id in 0..MAX_GET_SCHEDULES {
        ids.push_back(u64::from(id));
    }
    let records = client.get_schedules(&ids);
    assert_eq!(records.len(), MAX_GET_SCHEDULES);
    assert!(records.iter().all(|record| record.is_none()));

    ids.push_back(u64::from(MAX_GET_SCHEDULES));
    assert_eq!(
        client.try_get_schedules(&ids),
        Err(Ok(Error::BatchTooLarge))
    );
}

/// The bound is measured: `MAX_GET_SCHEDULES` maximum-shaped schedules must
/// fit Mainnet's 16,384-byte events-plus-return transaction limit with at
/// least 15% headroom. `get_schedules` emits no events, so only the serialized
/// return value is counted (XDR, as the network meters it).
#[test]
fn max_get_schedules_fits_mainnet_limits() {
    use soroban_sdk::xdr::ToXdr;

    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let long_ref = String::from_str(&env, &"r".repeat(64));
    // Latest first_due whose last period still fits in u64 (create_schedule
    // rejects overflowing schedules).
    let last_period_offset = u64::from(u32::MAX - 1);
    let first_due = u64::MAX - last_period_offset;
    let mut ids = Vec::new(&env);
    for _ in 0..MAX_GET_SCHEDULES {
        ids.push_back(client.create_schedule(
            &payer,
            &payee,
            &token_id,
            &i128::MAX,
            &long_ref,
            &releaser,
            &Some(u64::MAX),
            &1,
            &u32::MAX,
            &first_due,
        ));
    }

    let records = client.get_schedules(&ids);
    assert_eq!(records.len(), MAX_GET_SCHEDULES);
    assert!(records.iter().all(|record| record.is_some()));
    let events_bytes: usize = env
        .events()
        .all()
        .events()
        .iter()
        .map(|event| {
            use soroban_sdk::xdr::{Limits, WriteXdr};
            event.to_xdr(Limits::none()).unwrap().len()
        })
        .sum();
    let return_bytes = records.to_xdr(&env).len() as usize;
    assert!(
        events_bytes + return_bytes <= 16_384 * 85 / 100,
        "events {events_bytes} + return {return_bytes} bytes"
    );
}

#[test]
fn create_schedule_rejects_invalid_terms() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition_ref = String::from_str(&env, "subscription-1");

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &0,
            &condition_ref,
            &releaser,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidAmount))
    );
    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &condition_ref,
            &releaser,
            &None,
            &0,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidSchedule))
    );
    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &condition_ref,
            &releaser,
            &None,
            &PERIOD,
            &0,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidSchedule))
    );
    let too_long_ref = String::from_str(&env, &"a".repeat(65));
    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &too_long_ref,
            &releaser,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::ConditionRefTooLong))
    );
}

fn assert_rejected_schedule_left_no_state(
    env: &Env,
    client: &EscrowContractClient,
    contract_id: &Address,
) {
    // The test SDK retains only the last invocation's events, so assert this
    // before querying the schedule or counter.
    assert!(env
        .events()
        .all()
        .filter_by_contract(contract_id)
        .events()
        .is_empty());
    assert_eq!(
        client.try_get_schedule(&0),
        Err(Ok(docforum_escrow::Error::NotFound))
    );
    let next_schedule_id: Option<u64> = env.as_contract(contract_id, || {
        env.storage().instance().get(&DataKey::NextScheduleId)
    });
    assert_eq!(next_schedule_id, None);
}

#[test]
fn create_schedule_rejects_contract_payee_without_writes() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &contract_id,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &releaser,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidPayeeList))
    );
    assert_rejected_schedule_left_no_state(&env, &client, &contract_id);
}

#[test]
fn create_schedule_rejects_contract_releaser_without_writes() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &contract_id,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidReleaser))
    );
    assert_rejected_schedule_left_no_state(&env, &client, &contract_id);
}

#[test]
fn create_schedule_rejects_last_due_overflow_without_writes() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let first_due = u64::MAX - 1;

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &releaser,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &first_due,
        ),
        Err(Ok(docforum_escrow::Error::InvalidSchedule))
    );
    assert_rejected_schedule_left_no_state(&env, &client, &contract_id);
}

#[test]
fn create_schedule_rejects_period_offset_multiplication_overflow_without_writes() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &releaser,
            &None,
            &u64::MAX,
            &TOTAL_PERIODS,
            &0,
        ),
        Err(Ok(docforum_escrow::Error::InvalidSchedule))
    );
    assert_rejected_schedule_left_no_state(&env, &client, &contract_id);
}

#[test]
fn create_schedule_rejects_refund_window_overflow_without_writes() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(u64::MAX - 1);
    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(
        client.try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &releaser,
            &Some(2),
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        ),
        Err(Ok(docforum_escrow::Error::InvalidSchedule))
    );
    assert_rejected_schedule_left_no_state(&env, &client, &contract_id);
}

#[test]
fn exact_last_due_boundary_is_accepted_and_funds_every_period() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &(AMOUNT * TOTAL_PERIODS as i128));
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let last_period_offset = PERIOD * u64::from(TOTAL_PERIODS - 1);
    let first_due = u64::MAX - last_period_offset;
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "boundary-subscription"),
        &releaser,
        &None,
        &PERIOD,
        &TOTAL_PERIODS,
        &first_due,
    );
    for period in 0..TOTAL_PERIODS {
        let due = first_due + u64::from(period) * PERIOD;
        env.ledger().set_timestamp(due);
        assert_eq!(client.fund_next(&schedule_id), u64::from(period));
    }

    let schedule = client.get_schedule(&schedule_id);
    assert_eq!(schedule.periods_funded, TOTAL_PERIODS);
    assert_eq!(schedule.next_due, u64::MAX);
}

#[test]
fn create_schedule_requires_payer_auth() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    env.set_auths(&[]);

    assert!(client
        .try_create_schedule(
            &payer,
            &payee,
            &token_id,
            &AMOUNT,
            &String::from_str(&env, "subscription-1"),
            &releaser,
            &None,
            &PERIOD,
            &TOTAL_PERIODS,
            &FIRST_DUE,
        )
        .is_err());
}

#[test]
fn fund_next_creates_one_normal_escrow_per_period() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);

    let escrow_id = client.fund_next(&schedule_id);

    assert_eq!(escrow_id, 0);
    let escrow = client.get_escrow(&escrow_id);
    assert_eq!(escrow.payer, payer);
    assert_eq!(escrow.payee, payee);
    assert_eq!(escrow.token, token_id);
    assert_eq!(escrow.amount, AMOUNT);
    assert_eq!(escrow.status, EscrowStatus::Funded);
    assert_eq!(token.balance(&payer), 1_000 - AMOUNT);
    assert_eq!(token.balance(&contract_id), AMOUNT);
    let schedule = client.get_schedule(&schedule_id);
    assert_eq!(schedule.periods_funded, 1);
    assert_eq!(schedule.next_due, FIRST_DUE + PERIOD);
}

#[test]
fn fund_next_rejects_an_early_trigger() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE - 1);

    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::ScheduleTooEarly))
    );
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 0);
}

#[test]
fn fund_next_stops_when_the_allowance_runs_out() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &AMOUNT,
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);
    assert_eq!(client.fund_next(&schedule_id), 0);

    env.ledger().set_timestamp(FIRST_DUE + PERIOD);
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::AllowanceExhausted))
    );
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 1);
}

#[test]
fn fund_next_respects_allowance_expiration() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let now_seq = env.ledger().get().sequence_number;
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(now_seq + 5),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);
    assert_eq!(client.fund_next(&schedule_id), 0);

    env.ledger().set_sequence_number(now_seq + 6);
    env.ledger().set_timestamp(FIRST_DUE + PERIOD);
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::AllowanceExhausted))
    );
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 1);
}

#[test]
fn fund_next_needs_no_signature_from_keeper_or_payer() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.set_auths(&[]);
    env.ledger().set_timestamp(FIRST_DUE);

    // The keeper is whoever calls; the payer signed nothing for this call.
    // The allowance is the authorization.
    assert!(client.try_fund_next(&schedule_id).is_ok());
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 1);
}

#[test]
fn late_trigger_funds_one_period_at_a_time() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE + 3 * PERIOD);

    assert_eq!(client.fund_next(&schedule_id), 0);
    let schedule = client.get_schedule(&schedule_id);
    assert_eq!(schedule.periods_funded, 1);
    assert_eq!(schedule.next_due, FIRST_DUE + PERIOD);

    // The next period is already due, so it funds immediately — but still
    // one escrow per call, never several at once.
    assert_eq!(client.fund_next(&schedule_id), 1);
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 2);
}

#[test]
fn cancel_stops_future_periods_and_leaves_escrows_alone() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);
    let escrow_id = client.fund_next(&schedule_id);

    client.cancel_schedule(&schedule_id, &payer);
    assert!(client.get_schedule(&schedule_id).cancelled);

    env.ledger().set_timestamp(FIRST_DUE + PERIOD);
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::ScheduleCancelled))
    );
    assert_eq!(
        client.try_cancel_schedule(&schedule_id, &payer),
        Err(Ok(docforum_escrow::Error::ScheduleCancelled))
    );
    assert_eq!(client.get_status(&escrow_id), EscrowStatus::Funded);
}

#[test]
fn cancel_requires_the_payer() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    let stranger = Address::generate(&env);
    assert_eq!(
        client.try_cancel_schedule(&schedule_id, &stranger),
        Err(Ok(docforum_escrow::Error::Unauthorized))
    );
    assert_eq!(
        client.try_cancel_schedule(&999, &payer),
        Err(Ok(docforum_escrow::Error::NotFound))
    );
    assert!(!client.get_schedule(&schedule_id).cancelled);
}

#[test]
fn complete_schedule_rejects_further_funding() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    for period in 0..TOTAL_PERIODS {
        env.ledger()
            .set_timestamp(FIRST_DUE + period as u64 * PERIOD);
        assert_eq!(client.fund_next(&schedule_id), period as u64);
    }
    env.ledger()
        .set_timestamp(FIRST_DUE + TOTAL_PERIODS as u64 * PERIOD);
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::ScheduleComplete))
    );
    assert_eq!(
        client.get_schedule(&schedule_id).periods_funded,
        TOTAL_PERIODS
    );
}

#[test]
fn period_escrow_carries_the_schedules_refund_after() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    // The window is relative: funded at FIRST_DUE, the period escrow's
    // deadline is FIRST_DUE + window.
    let window: u64 = 100_000;
    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "subscription-1"),
        &releaser,
        &Some(window),
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    );
    env.ledger().set_timestamp(FIRST_DUE);
    let escrow_id = client.fund_next(&schedule_id);
    assert_eq!(
        client.get_escrow(&escrow_id).refund_after,
        Some(FIRST_DUE + window)
    );
}

#[test]
fn fund_next_succeeds_after_first_period_refund_deadline() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    // A short refund window: the first period's deadline passes before
    // the second period is due. With the old absolute deadline, the
    // second fund_next would have failed with InvalidRefundAfter.
    let window: u64 = 500;
    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "subscription-1"),
        &releaser,
        &Some(window),
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    );
    env.ledger().set_timestamp(FIRST_DUE);
    let first = client.fund_next(&schedule_id);
    assert_eq!(
        client.get_escrow(&first).refund_after,
        Some(FIRST_DUE + window)
    );

    // Past the first period's refund deadline, the next period still
    // funds — it gets a fresh deadline of its own.
    env.ledger().set_timestamp(FIRST_DUE + PERIOD);
    let second = client.fund_next(&schedule_id);
    assert_eq!(
        client.get_escrow(&second).refund_after,
        Some(FIRST_DUE + PERIOD + window)
    );
}

#[test]
fn fund_next_with_zero_refund_window_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    // A zero window is accepted at creation but can never fund: the
    // period escrow's deadline would be now, which the creation path
    // rejects.
    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "subscription-1"),
        &releaser,
        &Some(0),
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    );
    env.ledger().set_timestamp(FIRST_DUE);
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::InvalidRefundAfter))
    );
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 0);
}

#[test]
fn fund_next_uses_the_payers_signature_tree() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );

    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);
    let transfer_from = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer_from",
        args: (
            contract_id.clone(),
            payer.clone(),
            contract_id.clone(),
            AMOUNT,
        )
            .into_val(&env),
        sub_invokes: &[],
    };
    let invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "fund_next",
        args: (schedule_id,).into_val(&env),
        sub_invokes: &[transfer_from],
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &invoke,
    }]);

    assert_eq!(client.fund_next(&schedule_id), 0);
}

#[test]
fn schedule_archival_fails_then_restores_and_funds_next_period() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * 2),
        &(env.ledger().get().sequence_number + 5_000_000),
    );

    // The period is longer than the schedule TTL window, so the entry archives
    // between periods unless a caller restores it.
    let long_period = (ESCROW_EXTEND_TO as u64 + 100) * 5;
    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "monthly-subscription"),
        &releaser,
        &None,
        &long_period,
        &2,
        &FIRST_DUE,
    );
    env.ledger().set_timestamp(FIRST_DUE);
    let first_escrow = client.fund_next(&schedule_id);
    assert_eq!(first_escrow, 0);

    // Snapshot the live record, then push the ledger past its live-until.
    let saved = client.get_schedule(&schedule_id);
    let seq = env.ledger().sequence();
    env.ledger()
        .set_sequence_number(seq + ESCROW_EXTEND_TO + 100);
    env.ledger().set_timestamp(FIRST_DUE + long_period);

    // Under Soroban protocol 23+, the test host auto-restores an archived
    // persistent entry when it is read. Remove the entry to model the state
    // before restoration: reads and funding fail as missing/archived entries do.
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .remove(&DataKey::RecurringSchedule(schedule_id));
    });
    assert_eq!(
        client.try_get_schedule(&schedule_id),
        Err(Ok(docforum_escrow::Error::NotFound))
    );
    assert_eq!(
        client.try_fund_next(&schedule_id),
        Err(Ok(docforum_escrow::Error::NotFound))
    );

    // Restore the archived record the same way the host restores a persistent
    // entry from its archive: write it back with a fresh TTL.
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::RecurringSchedule(schedule_id), &saved);
        env.storage().persistent().extend_ttl(
            &DataKey::RecurringSchedule(schedule_id),
            ESCROW_EXTEND_TO / 2,
            ESCROW_EXTEND_TO,
        );
    });

    let restored = client.get_schedule(&schedule_id);
    assert_eq!(restored.periods_funded, 1);
    assert_eq!(restored.next_due, FIRST_DUE + long_period);

    let second_escrow = client.fund_next(&schedule_id);
    assert_eq!(second_escrow, 1);
    let funded = client.get_schedule(&schedule_id);
    assert_eq!(funded.periods_funded, 2);
    assert_eq!(funded.next_due, FIRST_DUE + long_period);

    let period = client.get_escrow(&second_escrow);
    assert_eq!(period.payer, payer);
    assert_eq!(period.payee, payee);
    assert_eq!(period.token, token_id);
    assert_eq!(period.amount, AMOUNT);
    assert_eq!(period.status, EscrowStatus::Funded);
    assert_eq!(token.balance(&contract_id), AMOUNT * 2);

    // NextScheduleId must never be reused after the archive/restore cycle.
    let next_schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &String::from_str(&env, "next-subscription"),
        &releaser,
        &None,
        &PERIOD,
        &TOTAL_PERIODS,
        &(FIRST_DUE + 2 * long_period),
    );
    assert_eq!(next_schedule_id, 1);
    assert_eq!(client.get_schedule(&next_schedule_id).payer, payer);
}

// --- exact authorization trees (issue #523) -------------------------------

#[test]
fn create_schedule_records_only_the_payers_exact_tree() {
    let env = Env::default();
    env.mock_all_auths(); // fixture minting only
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition = String::from_str(&env, "subscription-1");

    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_schedule",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            AMOUNT,
            condition.clone(),
            releaser.clone(),
            None::<u64>,
            PERIOD,
            TOTAL_PERIODS,
            FIRST_DUE,
        )
            .into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create,
    }]);

    let schedule_id = client.create_schedule(
        &payer,
        &payee,
        &token_id,
        &AMOUNT,
        &condition,
        &releaser,
        &None,
        &PERIOD,
        &TOTAL_PERIODS,
        &FIRST_DUE,
    );

    auth::assert_auth_tree(&env, &payer, &create);
    assert_eq!(schedule_id, 0);
    // Creation moves nothing: no nested token call, no balance change.
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.balance(&contract_id), 0);
}

#[test]
fn fund_next_records_no_authorization_tree() {
    let env = Env::default();
    env.mock_all_auths(); // approve and schedule setup only
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    asset.approve(
        &payer,
        &contract_id,
        &(AMOUNT * TOTAL_PERIODS as i128),
        &(env.ledger().get().sequence_number + 100_000),
    );
    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    env.ledger().set_timestamp(FIRST_DUE);

    // The keeper signs nothing and the payer signs nothing here: the
    // allowance is the authorization, so no auth tree is recorded.
    env.mock_auths(&[]);
    let escrow_id = client.fund_next(&schedule_id);

    assert!(env.auths().is_empty());
    let escrow = client.get_escrow(&escrow_id);
    assert_eq!(escrow.amount, AMOUNT);
    assert_eq!(token.balance(&payer), 1_000 - AMOUNT);
    assert_eq!(token.balance(&contract_id), AMOUNT);
    assert_eq!(client.get_schedule(&schedule_id).periods_funded, 1);
}

#[test]
fn cancel_schedule_records_only_the_payers_exact_tree() {
    let env = Env::default();
    env.mock_all_auths(); // fixture setup only
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);

    let cancel = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "cancel_schedule",
        args: (schedule_id, payer.clone()).into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &cancel,
    }]);

    client.cancel_schedule(&schedule_id, &payer);

    auth::assert_auth_tree(&env, &payer, &cancel);
    assert!(client.get_schedule(&schedule_id).cancelled);
}

#[test]
fn cancel_schedule_rejects_a_wrong_signer_with_the_exact_tree() {
    let env = Env::default();
    env.mock_all_auths(); // fixture setup only
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let schedule_id = create_schedule(&client, &env, &payer, &payee, &token_id, &releaser);
    let stranger = Address::generate(&env);

    let cancel = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "cancel_schedule",
        args: (schedule_id, payer.clone()).into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &cancel,
    }]);

    assert!(matches!(
        client.try_cancel_schedule(&schedule_id, &payer),
        Err(Err(soroban_sdk::InvokeError::Abort))
    ));
    assert!(!client.get_schedule(&schedule_id).cancelled);
}
