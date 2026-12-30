// Phase E5 tests — deploy-time per-token maximum escrow amount (issue #56).
//
// The cap is immutable for the deployment and bounds every deposit path:
// `create_escrow` and its variants (including batch items, streams,
// milestones and recurring periods), `top_up`, pooled creation and
// contributions, and migration imports. An amount equal to the cap is
// allowed; one unit over is rejected with `TokenCapExceeded`. Tokens without
// a cap entry remain uncapped.

use docforum_escrow::{
    CreateItem, Error, EscrowContract, EscrowContractClient, EscrowStatus, TokenCap,
};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, InvokeError, String, Vec,
};

fn setup_token(env: &Env) -> (Address, TokenClient<'_>, StellarAssetClient<'_>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    (
        contract_id.address(),
        TokenClient::new(env, &contract_id.address()),
        StellarAssetClient::new(env, &contract_id.address()),
    )
}

fn deploy(env: &Env, caps: Vec<TokenCap>) -> EscrowContractClient<'_> {
    let custodian = Address::generate(env);
    let contract_id = env.register(EscrowContract, (Vec::<Address>::new(env), custodian, caps));
    EscrowContractClient::new(env, &contract_id)
}

fn cap(_env: &Env, token: &Address, max_amount: i128) -> TokenCap {
    TokenCap {
        token: token.clone(),
        max_amount,
    }
}

fn assert_contract_error<T: core::fmt::Debug, E: core::fmt::Debug>(
    result: Result<Result<T, E>, Result<Error, InvokeError>>,
    expected: Error,
) {
    match result {
        Err(Ok(err)) => assert_eq!(err, expected),
        other => panic!("expected contract error {expected:?}, got {other:?}"),
    }
}

#[test]
fn constructor_stores_caps_and_getter_returns_them() {
    let env = Env::default();
    let (token_a, _, _) = setup_token(&env);
    let (token_b, _, _) = setup_token(&env);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token_a, 1_000));
    caps.push_back(cap(&env, &token_b, 5_000));

    let client = deploy(&env, caps.clone());
    assert_eq!(client.get_token_caps(), caps);
}

#[test]
fn empty_caps_leave_tokens_uncapped() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &100_000);
    let client = deploy(&env, Vec::new(&env));
    assert_eq!(client.get_token_caps(), Vec::<TokenCap>::new(&env));

    let id = client.create_escrow(
        &payer,
        &Address::generate(&env),
        &token,
        &100_000,
        &String::from_str(&env, "uncapped"),
        &Address::generate(&env),
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(client.get_escrow(&id).amount, 100_000);
}

#[test]
fn create_at_cap_is_allowed_and_one_over_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let condition = String::from_str(&env, "cap-boundary");

    let at_cap = client.create_escrow(
        &payer, &payee, &token, &1_000, &condition, &releaser, &None, &false, &None, &None, &None,
    );
    assert_eq!(client.get_escrow(&at_cap).amount, 1_000);

    assert_contract_error(
        client.try_create_escrow(
            &payer, &payee, &token, &1_001, &condition, &releaser, &None, &false, &None, &None,
            &None,
        ),
        Error::TokenCapExceeded,
    );
    // The rejected creation consumed no id and moved no funds.
    assert_eq!(client.next_escrow_id(), 1);
    assert_eq!(asset.balance(&payer), 4_000);
}

#[test]
fn token_without_a_cap_entry_is_uncapped() {
    let env = Env::default();
    env.mock_all_auths();
    let (capped_token, _, capped_asset) = setup_token(&env);
    let (other_token, _, other_asset) = setup_token(&env);
    let payer = Address::generate(&env);
    capped_asset.mint(&payer, &5_000);
    other_asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &capped_token, 100));
    let client = deploy(&env, caps);

    // Uncapped token: any amount goes through.
    client.create_escrow(
        &payer,
        &Address::generate(&env),
        &other_token,
        &5_000,
        &String::from_str(&env, "other"),
        &Address::generate(&env),
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert_contract_error(
        client.try_create_escrow(
            &payer,
            &Address::generate(&env),
            &capped_token,
            &101,
            &String::from_str(&env, "capped"),
            &Address::generate(&env),
            &None,
            &false,
            &None,
            &None,
            &None,
        ),
        Error::TokenCapExceeded,
    );
}

#[test]
fn top_up_is_allowed_up_to_the_cap_and_rejected_past_it() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);
    let id = client.create_escrow(
        &payer,
        &Address::generate(&env),
        &token,
        &600,
        &String::from_str(&env, "top-up-cap"),
        &Address::generate(&env),
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    client.top_up(&id, &payer, &400);
    assert_eq!(client.get_escrow(&id).amount, 1_000);
    assert_eq!(asset.balance(&payer), 4_000);

    // One unit over the cap — even though the increment itself is tiny — fails.
    assert_contract_error(client.try_top_up(&id, &payer, &1), Error::TokenCapExceeded);
    assert_eq!(client.get_escrow(&id).amount, 1_000);
    assert_eq!(asset.balance(&payer), 4_000);
}

#[test]
fn batch_creation_checks_each_item_and_is_atomic() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);

    let mut items = Vec::new(&env);
    for (amount, ref_suffix) in [(500i128, "ok"), (1_001, "too-big")] {
        items.push_back(CreateItem {
            payee: Address::generate(&env),
            token: token.clone(),
            amount,
            condition_ref: String::from_str(&env, ref_suffix),
            releaser: Address::generate(&env),
            refund_after: None,
        });
    }
    assert_contract_error(
        client.try_create_escrows(&payer, &items),
        Error::TokenCapExceeded,
    );
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(asset.balance(&payer), 5_000);

    // Each item at the cap is accepted.
    let mut good_items = Vec::new(&env);
    for (amount, ref_suffix) in [(400i128, "a"), (1_000, "b")] {
        good_items.push_back(CreateItem {
            payee: Address::generate(&env),
            token: token.clone(),
            amount,
            condition_ref: String::from_str(&env, ref_suffix),
            releaser: Address::generate(&env),
            refund_after: None,
        });
    }
    let ids = client.create_escrows(&payer, &good_items);
    assert_eq!(ids.len(), 2);
    assert_eq!(client.get_escrow(&ids.get(0).unwrap()).amount, 400);
    assert_eq!(client.get_escrow(&ids.get(1).unwrap()).amount, 1_000);
}

#[test]
fn streamed_and_milestone_creation_enforce_the_cap() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);

    let schedule = docforum_escrow::VestingSchedule {
        start: 0,
        end: 100,
        cliff: None,
    };
    assert_contract_error(
        client.try_create_streamed_escrow(
            &payer,
            &Address::generate(&env),
            &token,
            &1_001,
            &String::from_str(&env, "stream"),
            &Address::generate(&env),
            &None,
            &schedule,
        ),
        Error::TokenCapExceeded,
    );

    let mut tranches = Vec::new(&env);
    tranches.push_back(600i128);
    tranches.push_back(600i128);
    assert_contract_error(
        client.try_create_milestone_escrow(
            &payer,
            &Address::generate(&env),
            &token,
            &1_200,
            &String::from_str(&env, "milestones"),
            &Address::generate(&env),
            &None,
            &false,
            &None,
            &None,
            &None,
            &tranches,
        ),
        Error::TokenCapExceeded,
    );
}

#[test]
fn pooled_creation_and_contribution_enforce_the_cap() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);

    assert_contract_error(
        client.try_create_pooled_escrow(
            &payer,
            &Address::generate(&env),
            &token,
            &1_001,
            &String::from_str(&env, "pool"),
            &Address::generate(&env),
            &2_000,
        ),
        Error::TokenCapExceeded,
    );

    let id = client.create_pooled_escrow(
        &payer,
        &Address::generate(&env),
        &token,
        &1_000,
        &String::from_str(&env, "pool"),
        &Address::generate(&env),
        &2_000,
    );
    client.contribute(&id, &payer, &1_000);
    assert_eq!(client.get_escrow(&id).amount, 1_000);
}

#[test]
fn recurring_schedule_and_fund_next_enforce_the_cap() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &5_000);
    let mut caps = Vec::new(&env);
    caps.push_back(cap(&env, &token, 1_000));
    let client = deploy(&env, caps);

    assert_contract_error(
        client.try_create_schedule(
            &payer,
            &Address::generate(&env),
            &token,
            &1_001,
            &String::from_str(&env, "schedule"),
            &Address::generate(&env),
            &None,
            &60,
            &2,
            &0,
        ),
        Error::TokenCapExceeded,
    );

    let schedule_id = client.create_schedule(
        &payer,
        &Address::generate(&env),
        &token,
        &1_000,
        &String::from_str(&env, "schedule"),
        &Address::generate(&env),
        &None,
        &60,
        &1,
        &0,
    );
    asset.approve(
        &payer,
        &client.address,
        &1_000,
        &(env.ledger().get().sequence_number + 100_000),
    );
    let escrow_id = client.fund_next(&schedule_id);
    assert_eq!(client.get_escrow(&escrow_id).amount, 1_000);
    assert_eq!(client.get_escrow(&escrow_id).status, EscrowStatus::Funded);
}
