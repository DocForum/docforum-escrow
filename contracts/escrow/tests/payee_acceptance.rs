use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus, SettleAction};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, String,
};

const ACCEPTED_AT: u64 = 1_000;

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    token: TokenClient<'a>,
    contract_id: Address,
    token_id: Address,
    pause_admin: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
    id: u64,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let token_id = env
        .register_stellar_asset_contract_v2(Address::generate(env))
        .address();
    let token = TokenClient::new(env, &token_id);
    let asset = StellarAssetClient::new(env, &token_id);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    let pause_admin = Address::generate(env);
    asset.mint(&payer, &500);
    let contract_id = env.register(
        EscrowContract,
        (
            soroban_sdk::Vec::<Address>::new(env),
            pause_admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);
    let id = client.create_escrow_with_acceptance(
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(env, "acceptance-test"),
        &releaser,
        &None,
        &true,
        &None,
    );
    Fixture {
        client,
        token,
        contract_id,
        token_id,
        pause_admin,
        payer,
        payee,
        releaser,
        id,
    }
}

#[test]
fn required_acceptance_blocks_release_until_payee_accepts() {
    let env = Env::default();
    let f = setup(&env);
    assert!(f.client.try_release(&f.id, &f.releaser).is_err());
    assert_eq!(f.client.get_status(&f.id), EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.contract_id), 300);

    f.client.accept(&f.id, &f.payee);
    let data = f.client.get_escrow(&f.id);
    assert!(data.requires_acceptance);
    assert!(data.accepted_at.is_some());
    assert!(f.client.try_accept(&f.id, &f.payee).is_err());
    f.client.release(&f.id, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 300);
}

#[test]
fn acceptance_requires_the_payee_and_only_works_while_funded() {
    let env = Env::default();
    let f = setup(&env);
    let stranger = Address::generate(&env);
    assert!(f.client.try_accept(&f.id, &stranger).is_err());
    f.client.refund(&f.id, &f.releaser);
    assert!(f.client.try_accept(&f.id, &f.payee).is_err());
}

#[test]
fn legacy_creation_keeps_acceptance_opt_out() {
    let env = Env::default();
    env.mock_all_auths();
    let token_id = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let token = TokenClient::new(&env, &token_id);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    StellarAssetClient::new(&env, &token_id).mint(&payer, &100);
    let contract_id = env.register(
        EscrowContract,
        (
            soroban_sdk::Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &100,
        &String::from_str(&env, "legacy"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let data = client.get_escrow(&id);
    assert!(!data.requires_acceptance);
    assert_eq!(data.accepted_at, None);
    client.release(&id, &releaser);
    assert_eq!(token.balance(&payee), 100);
}

#[test]
fn second_accept_is_rejected_and_keeps_the_first_acceptance() {
    let env = Env::default();
    let f = setup(&env);
    env.ledger().set_timestamp(ACCEPTED_AT);

    f.client.accept(&f.id, &f.payee);
    let first = f.client.get_escrow(&f.id);
    assert_eq!(first.accepted_at, Some(ACCEPTED_AT));
    assert_eq!(first.status, EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 0);

    assert_eq!(
        f.client.try_accept(&f.id, &f.payee),
        Err(Ok(Error::AlreadyAccepted))
    );
    let after = f.client.get_escrow(&f.id);
    assert_eq!(after.accepted_at, Some(ACCEPTED_AT));
    assert_eq!(after.status, EscrowStatus::Funded);
    assert_eq!(after.payee, f.payee);
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn accept_on_an_escrow_without_the_gate_is_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let ungated = f.client.create_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "ungated"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert_eq!(
        f.client.try_accept(&ungated, &f.payee),
        Err(Ok(Error::AcceptanceNotConfigured))
    );
    let data = f.client.get_escrow(&ungated);
    assert!(!data.requires_acceptance);
    assert_eq!(data.accepted_at, None);
    assert_eq!(data.status, EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.contract_id), 400);
    assert_eq!(f.token.balance(&f.payee), 0);

    f.client.release(&ungated, &f.releaser);
    assert_eq!(f.client.get_status(&ungated), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.payee), 100);
    assert_eq!(f.token.balance(&f.contract_id), 300);
}

#[test]
fn accept_emits_the_accepted_event_with_payee_and_timestamp() {
    let env = Env::default();
    let f = setup(&env);
    env.ledger().set_timestamp(ACCEPTED_AT);

    f.client.accept(&f.id, &f.payee);
    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (symbol_short!("accepted"), f.id).into_val(&env),
                (f.payee.clone(), ACCEPTED_AT).into_val(&env),
            ),
        ]
    );

    let data = f.client.get_escrow(&f.id);
    assert_eq!(data.accepted_at, Some(ACCEPTED_AT));
    assert_eq!(data.status, EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn acceptance_after_transfer_payee_only_the_new_payee_may_accept() {
    let env = Env::default();
    let f = setup(&env);
    let new_payee = Address::generate(&env);
    f.client.transfer_payee(&f.id, &f.payee, &new_payee);
    assert_eq!(f.client.get_escrow(&f.id).payee, new_payee);
    env.ledger().set_timestamp(ACCEPTED_AT);

    assert_eq!(
        f.client.try_accept(&f.id, &f.payee),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(f.client.try_accept(&f.id, &new_payee), Ok(Ok(())));

    let data = f.client.get_escrow(&f.id);
    assert_eq!(data.payee, new_payee);
    assert_eq!(data.accepted_at, Some(ACCEPTED_AT));
    assert_eq!(data.status, EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 0);
    assert_eq!(f.token.balance(&new_payee), 0);

    f.client.release(&f.id, &f.releaser);
    assert_eq!(f.token.balance(&new_payee), 300);
    assert_eq!(f.token.balance(&f.payee), 0);
}

#[test]
fn settle_many_release_on_unaccepted_escrow_is_rejected_and_moves_no_funds() {
    let env = Env::default();
    let f = setup(&env);
    let other = f.client.create_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "batch-unaccepted"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let ops = soroban_sdk::vec![
        &env,
        (f.id, SettleAction::Release),
        (other, SettleAction::Release),
    ];

    let results = f.client.settle_many(&f.releaser, &ops);
    assert_eq!(results.get(0).unwrap(), Err(Error::AcceptanceRequired));
    assert!(results.get(1).unwrap().is_ok());

    let unaccepted = f.client.get_escrow(&f.id);
    assert_eq!(unaccepted.accepted_at, None);
    assert_eq!(unaccepted.status, EscrowStatus::Funded);
    assert_eq!(f.client.get_status(&other), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 100);
}

#[test]
fn accept_still_works_while_the_contract_is_paused() {
    let env = Env::default();
    let f = setup(&env);
    f.client.pause(&f.pause_admin);
    assert!(f.client.is_paused());
    assert_eq!(
        f.client.try_create_escrow_with_acceptance(
            &f.payer,
            &f.payee,
            &f.token_id,
            &50,
            &String::from_str(&env, "blocked-while-paused"),
            &f.releaser,
            &None,
            &true,
            &None,
        ),
        Err(Ok(Error::Paused))
    );

    env.ledger().set_timestamp(ACCEPTED_AT);
    f.client.accept(&f.id, &f.payee);
    let data = f.client.get_escrow(&f.id);
    assert_eq!(data.accepted_at, Some(ACCEPTED_AT));
    assert_eq!(data.status, EscrowStatus::Funded);
    assert!(f.client.is_paused());
    assert_eq!(f.token.balance(&f.contract_id), 300);
    assert_eq!(f.token.balance(&f.payee), 0);

    f.client.release(&f.id, &f.releaser);
    assert_eq!(f.client.get_status(&f.id), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.payee), 300);
    assert!(f.client.is_paused());
}
