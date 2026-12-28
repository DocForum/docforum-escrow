use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus, VestingSchedule};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String, Vec,
};

#[path = "common/auth.rs"]
mod auth;

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    token: TokenClient<'a>,
    token_id: Address,
    contract_id: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
    escrow_id: u64,
}

fn fund_stream(env: &Env, amount: i128, schedule: VestingSchedule) -> Fixture<'_> {
    env.ledger().set_timestamp(100);
    env.mock_all_auths();

    let admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let token = TokenClient::new(env, &token_id);
    let asset = StellarAssetClient::new(env, &token_id);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    asset.mint(&payer, &1_000);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);
    let escrow_id = client.create_streamed_escrow(
        &payer,
        &payee,
        &token_id,
        &amount,
        &String::from_str(env, "linear-stream"),
        &releaser,
        &None,
        &schedule,
    );

    Fixture {
        client,
        token,
        token_id,
        contract_id,
        payer,
        payee,
        releaser,
        escrow_id,
    }
}

fn schedule(start: u64, end: u64, cliff: Option<u64>) -> VestingSchedule {
    VestingSchedule { start, end, cliff }
}

#[test]
fn integer_vesting_rounds_down_and_withdrawals_never_exceed_total() {
    let env = Env::default();
    let f = fund_stream(&env, 7, schedule(100, 107, None));

    assert_eq!(f.client.get_vesting(&f.escrow_id).claimable_amount, 0);
    env.ledger().set_timestamp(101);
    assert_eq!(f.client.get_vesting(&f.escrow_id).vested_amount, 1);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 1);

    env.ledger().set_timestamp(103);
    let midway = f.client.get_vesting(&f.escrow_id);
    assert_eq!(midway.vested_amount, 3);
    assert_eq!(midway.withdrawn_amount, 1);
    assert_eq!(midway.claimable_amount, 2);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 2);

    env.ledger().set_timestamp(107);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 4);
    assert_eq!(f.token.balance(&f.payee), 7);
    assert_eq!(f.client.get_vesting(&f.escrow_id).withdrawn_amount, 7);
    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &f.payee),
        Err(Ok(Error::NothingToWithdraw))
    );
}

#[test]
fn cliff_unlocks_accrued_amount_at_boundary() {
    let env = Env::default();
    let f = fund_stream(&env, 10, schedule(100, 200, Some(150)));

    env.ledger().set_timestamp(149);
    assert_eq!(f.client.get_vesting(&f.escrow_id).vested_amount, 0);
    env.ledger().set_timestamp(150);
    assert_eq!(f.client.get_vesting(&f.escrow_id).vested_amount, 5);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 5);
}

#[test]
fn every_timestamp_in_small_stream_is_monotone_and_capped() {
    let env = Env::default();
    let total = 23_i128;
    let start = 100_u64;
    let end = 117_u64;
    let f = fund_stream(&env, total, schedule(start, end, None));
    let mut withdrawn = 0_i128;

    for now in start..=end {
        env.ledger().set_timestamp(now);
        let expected_vested = total * (now - start) as i128 / (end - start) as i128;
        let info = f.client.get_vesting(&f.escrow_id);
        assert_eq!(info.vested_amount, expected_vested);
        assert!(info.vested_amount >= withdrawn);
        let claimable = expected_vested - withdrawn;
        if claimable > 0 {
            assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), claimable);
            withdrawn += claimable;
            let (balance, liabilities) = f.client.solvency(&f.token_id);
            assert_eq!(balance, total - withdrawn);
            assert_eq!(liabilities, balance);
        }
        assert!(withdrawn <= total);
    }

    assert_eq!(withdrawn, total);
    assert_eq!(f.token.balance(&f.payee), total);
}

#[test]
fn refund_pays_unwithdrawn_vested_amount_to_payee_and_remainder_to_payer() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(100, 200, None));

    env.ledger().set_timestamp(120);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 20);
    env.ledger().set_timestamp(150);
    f.client.refund(&f.escrow_id, &f.releaser);

    assert_eq!(f.token.balance(&f.payee), 50);
    assert_eq!(f.token.balance(&f.payer), 950);
    assert_eq!(f.token.balance(&f.contract_id), 0);
    assert_eq!(f.client.get_status(&f.escrow_id), EscrowStatus::Refunded);
    assert_eq!(f.client.get_vesting(&f.escrow_id).withdrawn_amount, 50);
    assert_eq!(f.client.get_vesting(&f.escrow_id).claimable_amount, 0);
}

#[test]
fn refund_before_stream_starts_returns_full_amount_to_payer() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(200, 300, None));

    f.client.refund(&f.escrow_id, &f.releaser);

    assert_eq!(f.token.balance(&f.payer), 1_000);
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn invalid_stream_schedules_are_rejected_before_funding() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(100);

    let admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let asset = StellarAssetClient::new(&env, &token_id);
    let token = TokenClient::new(&env, &token_id);
    let payer = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let invalid = client.try_create_streamed_escrow(
        &payer,
        &Address::generate(&env),
        &token_id,
        &100,
        &String::from_str(&env, "invalid-stream"),
        &Address::generate(&env),
        &None,
        &schedule(100, 100, None),
    );
    let invalid_cliff = client.try_create_streamed_escrow(
        &payer,
        &Address::generate(&env),
        &token_id,
        &100,
        &String::from_str(&env, "invalid-cliff"),
        &Address::generate(&env),
        &None,
        &schedule(100, 200, Some(99)),
    );

    assert_eq!(invalid, Err(Ok(Error::InvalidVestingSchedule)));
    assert_eq!(invalid_cliff, Err(Ok(Error::InvalidVestingSchedule)));
    assert_eq!(token.balance(&payer), 1_000);
}

#[test]
fn fixed_total_streams_reject_top_ups() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(100, 200, None));
    assert!(f.client.try_top_up(&f.escrow_id, &f.payer, &10).is_err());
}

#[test]
fn withdraw_authorization_is_payee_only_and_non_streamed_is_rejected() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(100, 200, None));
    env.ledger().set_timestamp(150);
    let stranger = Address::generate(&env);

    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &f.payer),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &f.releaser),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &stranger),
        Err(Ok(Error::Unauthorized))
    );

    let non_streamed = f.client.create_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "not-streamed"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(
        f.client.try_withdraw(&non_streamed, &f.payee),
        Err(Ok(Error::NotStreamed))
    );
}

#[test]
fn settled_stream_withdraw_fails_not_funded_and_vesting_claimable_is_zero() {
    let env = Env::default();

    let released = fund_stream(&env, 100, schedule(100, 200, None));
    released
        .client
        .release(&released.escrow_id, &released.releaser);
    assert_eq!(
        released
            .client
            .try_withdraw(&released.escrow_id, &released.payee),
        Err(Ok(Error::NotFunded))
    );
    let info = released.client.get_vesting(&released.escrow_id);
    assert_eq!(info.claimable_amount, 0);

    let refunded = fund_stream(&env, 100, schedule(100, 200, None));
    refunded
        .client
        .refund(&refunded.escrow_id, &refunded.releaser);
    assert_eq!(
        refunded
            .client
            .try_withdraw(&refunded.escrow_id, &refunded.payee),
        Err(Ok(Error::NotFunded))
    );
    let info = refunded.client.get_vesting(&refunded.escrow_id);
    assert_eq!(info.claimable_amount, 0);
}

#[test]
fn payee_transfer_moves_stream_withdraw_authority_without_repaying_withdrawals() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(100, 200, None));
    let new_payee = Address::generate(&env);

    env.ledger().set_timestamp(120);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 20);
    f.client.transfer_payee(&f.escrow_id, &f.payee, &new_payee);
    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &f.payee),
        Err(Ok(Error::Unauthorized))
    );

    env.ledger().set_timestamp(150);
    assert_eq!(f.client.withdraw(&f.escrow_id, &new_payee), 30);
    assert_eq!(f.token.balance(&f.payee), 20);
    assert_eq!(f.token.balance(&new_payee), 30);
    assert_eq!(f.client.get_vesting(&f.escrow_id).withdrawn_amount, 50);
}

#[test]
fn large_stream_withdrawals_track_liabilities_and_never_exceed_total() {
    let env = Env::default();
    env.ledger().set_timestamp(100);
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let asset = StellarAssetClient::new(&env, &token_id);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let total = i128::MAX / 2;
    asset.mint(&payer, &total);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let escrow_id = client.create_streamed_escrow(
        &payer,
        &payee,
        &token_id,
        &total,
        &String::from_str(&env, "large-stream"),
        &releaser,
        &None,
        &schedule(100, 100 + 10 * 365 * 24 * 60 * 60, None),
    );

    let mut withdrawn = 0_i128;
    for now in [
        100 + 365 * 24 * 60 * 60,
        100 + 5 * 365 * 24 * 60 * 60,
        100 + 10 * 365 * 24 * 60 * 60,
    ] {
        env.ledger().set_timestamp(now);
        let info = client.get_vesting(&escrow_id);
        assert!(info.vested_amount <= total);
        let paid = client.withdraw(&escrow_id, &payee);
        assert_eq!(paid, info.vested_amount - withdrawn);
        withdrawn += paid;
        let (_, liabilities) = client.solvency(&token_id);
        assert_eq!(liabilities, total - withdrawn);
        assert!(withdrawn <= total);
    }
}

#[test]
fn streamed_creation_requires_exact_payer_tree_with_nested_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let token = TokenClient::new(&env, &token_id);
    let asset = StellarAssetClient::new(&env, &token_id);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition_ref = String::from_str(&env, "exact-stream-auth");
    let vesting = schedule(100, 200, None);
    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_streamed_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            vesting.clone(),
        )
            .into_val(&env),
        sub_invokes: &[transfer],
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create,
    }]);
    let id = client.create_streamed_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &condition_ref,
        &releaser,
        &None,
        &vesting,
    );
    auth::assert_auth_tree(&env, &payer, &create);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&contract_id), 300);
    assert_eq!(client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn withdraw_requires_payee_auth_and_rejects_payer_auth() {
    let env = Env::default();
    let f = fund_stream(&env, 100, schedule(100, 200, None));
    env.ledger().set_timestamp(200);
    env.set_auths(&[]);
    let withdraw = MockAuthInvoke {
        contract: &f.contract_id,
        fn_name: "withdraw",
        args: (f.escrow_id, f.payee.clone()).into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[MockAuth {
        address: &f.payer,
        invoke: &withdraw,
    }]);
    assert!(f.client.try_withdraw(&f.escrow_id, &f.payee).is_err());
    assert_eq!(f.token.balance(&f.payee), 0);
    env.mock_auths(&[MockAuth {
        address: &f.payee,
        invoke: &withdraw,
    }]);
    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 100);
    auth::assert_auth_tree(&env, &f.payee, &withdraw);
    assert_eq!(f.token.balance(&f.payee), 100);
}
