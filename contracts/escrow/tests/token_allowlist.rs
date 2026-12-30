// Deploy-time immutable token allowlist (issue #36, threat model T5).

use docforum_escrow::{EscrowContract, EscrowContractClient};
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Vec,
};

fn create_token(env: &Env) -> (Address, TokenClient<'_>, StellarAssetClient<'_>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    (
        contract_id.address(),
        TokenClient::new(env, &contract_id.address()),
        StellarAssetClient::new(env, &contract_id.address()),
    )
}

fn create_escrow(
    env: &Env,
    client: &EscrowContractClient<'_>,
    token: &Address,
    payer: &Address,
) -> u64 {
    client.create_escrow(
        payer,
        &Address::generate(env),
        token,
        &100,
        &String::from_str(env, "allowlist-test"),
        &Address::generate(env),
        &None,
        &false,
        &None,
        &None,
        &None,
    )
}

#[test]
fn configured_allowlist_accepts_listed_token_and_rejects_unlisted_token() {
    let env = Env::default();
    env.mock_all_auths();
    let (allowed_token, _, allowed_asset) = create_token(&env);
    let (unlisted_token, _, unlisted_asset) = create_token(&env);
    let payer = Address::generate(&env);
    allowed_asset.mint(&payer, &500);
    unlisted_asset.mint(&payer, &500);

    let mut allowlist = Vec::new(&env);
    allowlist.push_back(allowed_token.clone());
    let contract_id = env.register(
        EscrowContract,
        (
            allowlist,
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(create_escrow(&env, &client, &allowed_token, &payer), 0);
    assert!(client
        .try_create_escrow(
            &payer,
            &Address::generate(&env),
            &unlisted_token,
            &100,
            &String::from_str(&env, "allowlist-test"),
            &Address::generate(&env),
            &None,
            &false,
            &None,
            &None,
            &None,
        )
        .is_err());
}

#[test]
fn get_allowed_tokens_returns_the_configured_list_in_order() {
    let env = Env::default();
    let allowed_a = Address::generate(&env);
    let allowed_b = Address::generate(&env);
    let mut allowlist = Vec::new(&env);
    allowlist.push_back(allowed_a.clone());
    allowlist.push_back(allowed_b.clone());

    let contract_id = env.register(
        EscrowContract,
        (
            allowlist.clone(),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    // Integrators read this on-chain instead of trusting deployment notes;
    // order is preserved so a recorded deployment can be compared directly.
    assert_eq!(client.get_allowed_tokens(), allowlist);
}

#[test]
fn get_allowed_tokens_returns_empty_for_an_open_allowlist() {
    let env = Env::default();
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    // Empty means "any token accepted", not "no token accepted".
    assert_eq!(client.get_allowed_tokens(), Vec::<Address>::new(&env));
}

#[test]
fn empty_allowlist_preserves_open_token_behavior() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = create_token(&env);
    let payer = Address::generate(&env);
    asset.mint(&payer, &100);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    assert_eq!(create_escrow(&env, &client, &token, &payer), 0);
}
