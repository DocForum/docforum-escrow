// Phase E1 tests — create_escrow + get_status. Per AGENTS.md hard rule 2:
// contract logic changes need tests here before merge.
//
// release()/refund() are Phase E2 — see tests/release_refund.rs.

use docforum_escrow::{EscrowContract, EscrowContractClient, EscrowStatus, CONTRACT_VERSION};
use soroban_sdk::{
    testutils::{Address as _, Events as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String, Vec,
};

#[path = "common/auth.rs"]
mod auth;

fn setup<'a>(env: &Env) -> (Address, TokenClient<'a>, StellarAssetClient<'a>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &contract_id.address());
    let asset = StellarAssetClient::new(env, &contract_id.address());
    (contract_id.address(), token, asset)
}

#[test]
fn version_reports_the_contract_semver() {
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

    // Compared with the constant, not a literal: the version is bumped by the
    // maintainer fold (contract-changes.d/), and a literal here broke every
    // open contract PR whenever it moved.
    assert_eq!(client.version(), String::from_str(&env, CONTRACT_VERSION));
}

#[test]
fn create_escrow_locks_funds_and_reports_funded() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, token, asset) = setup(&env);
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

    let escrow_id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "opaque-condition-ref"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert_eq!(escrow_id, 0);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&contract_id)
            .events()
            .len(),
        1
    );
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&contract_id), 300);
    assert_eq!(client.get_status(&escrow_id), EscrowStatus::Funded);
}

#[test]
fn uniqueness_rejects_duplicate_and_returns_original_id_via_query() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "same-agreement");

    let first = client.create_escrow_with_uniqueness(
        &payer,
        &payee,
        &token_id,
        &100,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    assert_eq!(
        client.try_create_escrow_with_uniqueness(
            &payer,
            &payee,
            &token_id,
            &100,
            &condition_ref,
            &releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &true,
        ),
        Err(Ok(docforum_escrow::Error::DuplicateConditionRef))
    );
    assert_eq!(
        client.get_unique_escrow(&payer, &condition_ref),
        Some(first)
    );
    assert_eq!(client.next_escrow_id(), 1);
}

#[test]
fn uniqueness_is_scoped_to_payer_and_disabled_creation_allows_duplicates() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer_a = Address::generate(&env);
    let payer_b = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer_a, &1_000);
    asset.mint(&payer_b, &1_000);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition_ref = String::from_str(&env, "same-ref");

    let first = client.create_escrow_with_uniqueness(
        &payer_a,
        &payee,
        &token_id,
        &100,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    let second = client.create_escrow_with_uniqueness(
        &payer_b,
        &payee,
        &token_id,
        &100,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    let legacy = client.create_escrow(
        &payer_a,
        &payee,
        &token_id,
        &100,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!((first, second, legacy), (0, 1, 2));
}

#[test]
fn uniqueness_key_survives_settlement_and_blocks_recreation() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "settled-agreement");
    let id = client.create_escrow_with_uniqueness(
        &payer,
        &payee,
        &token_id,
        &100,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    client.release(&id, &releaser);
    assert_eq!(client.get_unique_escrow(&payer, &condition_ref), Some(id));
    assert_eq!(
        client.try_create_escrow_with_uniqueness(
            &payer,
            &payee,
            &token_id,
            &100,
            &condition_ref,
            &releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &true,
        ),
        Err(Ok(docforum_escrow::Error::DuplicateConditionRef))
    );
}

#[test]
fn create_escrow_assigns_sequential_ids() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, asset) = setup(&env);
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

    let first = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &100,
        &String::from_str(&env, "ref-a"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let second = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &100,
        &String::from_str(&env, "ref-b"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert_eq!(first, 0);
    assert_eq!(second, 1);
}

#[test]
fn create_escrow_rejects_non_positive_amount() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, _asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let result = client.try_create_escrow(
        &payer,
        &payee,
        &token_id,
        &0,
        &String::from_str(&env, "ref"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert!(result.is_err());
}

#[test]
fn get_status_errors_for_unknown_escrow() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let result = client.try_get_status(&999);
    assert!(result.is_err());
}

#[test]
fn create_escrow_rejects_condition_ref_that_is_too_long() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, asset) = setup(&env);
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

    // 64 bytes is accepted (the bound is inclusive).
    let max_ref = "a".repeat(64);
    let result = client.try_create_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, &max_ref),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert!(result.is_ok());

    // 65 bytes is rejected with ConditionRefTooLong.
    let too_long_ref = "a".repeat(65);
    let result = client.try_create_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, &too_long_ref),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert!(result.is_err());
    assert_eq!(
        result.unwrap_err(),
        Ok(docforum_escrow::Error::ConditionRefTooLong)
    );
}

#[test]
fn callback_opt_in_requires_payee_authorization() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "payee-opt-in-auth");
    let invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            true,
        )
            .into_val(&env),
        sub_invokes: &[],
    };

    // The payer authorizes creation, but the opted-in payee does not.
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &invoke,
    }]);
    assert!(client
        .try_create_escrow(
            &payer,
            &payee,
            &token_id,
            &300,
            &condition_ref,
            &releaser,
            &None,
            &true,
            &None,
            &None,
            &None,
        )
        .is_err());
    assert_eq!(token.balance(&payer), 1_000);
    assert!(matches!(
        client.try_get_status(&0),
        Err(Ok(docforum_escrow::Error::NotFound))
    ));
}

#[test]
fn notified_creation_pins_payer_and_payee_authorization_trees() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "notify-payee-exact-auth");
    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let payer_tree = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            true,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &[transfer],
    };
    let payee_tree = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            true,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[
        MockAuth {
            address: &payer,
            invoke: &payer_tree,
        },
        MockAuth {
            address: &payee,
            invoke: &payee_tree,
        },
    ]);
    let id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &condition_ref,
        &releaser,
        &None,
        &true,
        &None,
        &None,
        &None,
    );
    auth::assert_auth_trees(&env, &[(&payer, &payer_tree), (&payee, &payee_tree)]);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn creation_requires_payer_auth_with_nested_token_transfer_tree() {
    let env = Env::default();
    env.mock_all_auths(); // authorize fixture minting; replaced with the exact call tree below
    let (token_id, token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "exact-create-auth");

    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let sub_invokes = [transfer];
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            false,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &sub_invokes,
    };

    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create,
    }]);
    let id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &300,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    auth::assert_auth_tree(&env, &payer, &create);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&contract_id), 300);
    assert_eq!(client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn opted_in_self_payee_creation_requires_the_payer_once() {
    let env = Env::default();
    env.mock_all_auths(); // fixture minting only
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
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
    let condition_ref = String::from_str(&env, "self-payee-notify");

    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let sub_invokes = [transfer];
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payer.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            true,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &sub_invokes,
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create,
    }]);

    let id = client.create_escrow(
        &payer,
        &payer,
        &token_id,
        &300,
        &condition_ref,
        &releaser,
        &None,
        &true,
        &None,
        &None,
        &None,
    );

    auth::assert_auth_tree(&env, &payer, &create);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(client.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn unique_creation_requires_exact_payer_tree_with_nested_transfer() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup(&env);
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
    let condition_ref = String::from_str(&env, "exact-unique-auth");
    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow_with_uniqueness",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            false,
            None::<Address>,
            None::<Address>,
            None::<u32>,
            true,
        )
            .into_val(&env),
        sub_invokes: &[transfer],
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create,
    }]);
    let id = client.create_escrow_with_uniqueness(
        &payer,
        &payee,
        &token_id,
        &300,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &true,
    );
    auth::assert_auth_tree(&env, &payer, &create);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(client.get_status(&id), EscrowStatus::Funded);
    assert_eq!(client.get_unique_escrow(&payer, &condition_ref), Some(id));
}

#[test]
fn creation_rejects_a_wrong_signer_even_with_the_exact_transfer_tree() {
    let env = Env::default();
    env.mock_all_auths(); // authorize fixture minting only
    let (token_id, token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let stranger = Address::generate(&env);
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
    let condition_ref = String::from_str(&env, "wrong-create-signer");

    let transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 300i128).into_val(&env),
        sub_invokes: &[],
    };
    let sub_invokes = [transfer];
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee,
            token_id.clone(),
            300i128,
            condition_ref.clone(),
            releaser,
            None::<u64>,
            false,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &sub_invokes,
    };

    env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &create,
    }]);
    let result = client.try_create_escrow(
        &payer,
        &Address::generate(&env),
        &token_id,
        &300,
        &condition_ref,
        &Address::generate(&env),
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert!(result.is_err());
    assert_eq!(token.balance(&payer), 1_000);
    assert!(matches!(
        client.try_get_status(&0),
        Err(Ok(docforum_escrow::Error::NotFound))
    ));
}

fn batch_of(env: &Env, token: &Address, count: u32) -> Vec<docforum_escrow::CreateItem> {
    let mut items = Vec::new(env);
    for _ in 0..count {
        items.push_back(docforum_escrow::CreateItem {
            payee: Address::generate(env),
            token: token.clone(),
            amount: 1,
            condition_ref: String::from_str(env, "batch"),
            releaser: Address::generate(env),
            refund_after: None,
        });
    }
    items
}

#[test]
fn create_escrows_rejects_one_item_over_the_batch_limit() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let payer = Address::generate(&env);
    asset.mint(&payer, &100);

    let oversized = batch_of(&env, &token, docforum_escrow::MAX_BATCH_SIZE + 1);
    assert_eq!(
        client.try_create_escrows(&payer, &oversized),
        Err(Ok(docforum_escrow::Error::BatchTooLarge))
    );

    // Recording auths for a full batch needs more memory than the default
    // test budget allows. Mainnet's limits on the invocation still apply.
    env.cost_estimate().budget().reset_unlimited();
    let full = batch_of(&env, &token, docforum_escrow::MAX_BATCH_SIZE);
    assert_eq!(
        client.create_escrows(&payer, &full).len(),
        docforum_escrow::MAX_BATCH_SIZE
    );
}

#[test]
fn create_escrows_creates_every_item_in_input_order() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, token_client, asset) = setup(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let payer = Address::generate(&env);
    asset.mint(&payer, &100);
    let mut items = batch_of(&env, &token, 3);
    for (index, amount) in [10i128, 20, 30].into_iter().enumerate() {
        let mut item = items.get_unchecked(u32::try_from(index).expect("index fits u32"));
        item.amount = amount;
        items.set(u32::try_from(index).expect("index fits u32"), item);
    }

    let ids = client.create_escrows(&payer, &items);

    assert_eq!(ids, soroban_sdk::vec![&env, 0u64, 1, 2]);
    for (id, item) in ids.iter().zip(items.iter()) {
        let stored = client.get_escrow(&id);
        assert_eq!(stored.payee, item.payee);
        assert_eq!(stored.amount, item.amount);
        assert_eq!(client.get_status(&id), EscrowStatus::Funded);
    }
    assert_eq!(token_client.balance(&contract_id), 60);
    assert_eq!(token_client.balance(&payer), 40);
}

#[test]
fn create_escrows_needs_one_payer_authorization_covering_every_transfer() {
    let env = Env::default();
    let (token, token_client, asset) = setup(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let payer = Address::generate(&env);
    env.mock_all_auths();
    asset.mint(&payer, &100);
    env.set_auths(&[]);
    let items = batch_of(&env, &token, 3);

    // Nobody signed: nothing is created.
    assert!(client.try_create_escrows(&payer, &items).is_err());
    assert_eq!(token_client.balance(&payer), 100);

    let transfer = MockAuthInvoke {
        contract: &token,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 1i128).into_val(&env),
        sub_invokes: &[],
    };
    let transfers = [transfer.clone(), transfer.clone(), transfer];
    let create = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrows",
        args: (payer.clone(), items.clone()).into_val(&env),
        sub_invokes: &transfers,
    };
    let ids = client
        .mock_auths(&[MockAuth {
            address: &payer,
            invoke: &create,
        }])
        .create_escrows(&payer, &items);
    auth::assert_auth_tree(&env, &payer, &create);

    assert_eq!(ids.len(), 3);
    assert_eq!(token_client.balance(&payer), 97);
}

#[test]
fn create_escrows_reverts_the_whole_batch_when_one_item_is_invalid() {
    let env = Env::default();
    env.mock_all_auths();
    let (token, token_client, asset) = setup(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let payer = Address::generate(&env);
    asset.mint(&payer, &100);
    let mut items = batch_of(&env, &token, 2);
    let mut invalid = items.get_unchecked(1);
    invalid.amount = 0;
    items.set(1, invalid);

    assert_eq!(
        client.try_create_escrows(&payer, &items),
        Err(Ok(docforum_escrow::Error::InvalidAmount))
    );

    assert_eq!(token_client.balance(&payer), 100);
    assert_eq!(token_client.balance(&contract_id), 0);
    assert!(client.try_get_status(&0).is_err());
}

/// `MAX_BATCH_SIZE` items with a maximum-length `condition_ref` and a refund
/// deadline must fit Mainnet's per-transaction limits. The binding one is
/// contract events + return value (16,384 bytes), so this sizes the events the
/// batch actually emitted (XDR, as the network meters them) and requires at
/// least 15% headroom. `Env::default()` enforces the other limits.
#[test]
fn max_create_batch_fits_mainnet_limits() {
    use soroban_sdk::xdr::{Limits, WriteXdr};

    let env = Env::default();
    env.mock_all_auths();
    let (token, _, asset) = setup(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let payer = Address::generate(&env);
    asset.mint(&payer, &1_000);
    let mut items = batch_of(&env, &token, docforum_escrow::MAX_BATCH_SIZE);
    for index in 0..items.len() {
        let mut item = items.get_unchecked(index);
        item.condition_ref = String::from_str(&env, &"r".repeat(64));
        item.refund_after = Some(u64::MAX);
        items.set(index, item);
    }

    // See create_escrows_rejects_one_item_over_the_batch_limit.
    env.cost_estimate().budget().reset_unlimited();
    let ids = client.create_escrows(&payer, &items);
    let events_bytes: usize = env
        .events()
        .all()
        .events()
        .iter()
        .map(|event| event.to_xdr(Limits::none()).unwrap().len())
        .sum();

    assert_eq!(ids.len(), docforum_escrow::MAX_BATCH_SIZE);
    // One id per item in the return value; a generous allowance.
    let return_bytes = 16 * docforum_escrow::MAX_BATCH_SIZE as usize + 64;
    assert!(
        events_bytes + return_bytes <= 16_384 * 85 / 100,
        "events {events_bytes} + return {return_bytes} bytes"
    );
}

#[test]
fn create_escrow_rejects_contract_as_payee_or_releaser() {
    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let external = Address::generate(&env);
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

    let payee_result = client.try_create_escrow(
        &payer,
        &contract_id,
        &token_id,
        &100,
        &String::from_str(&env, "contract-payee"),
        &external,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let releaser_result = client.try_create_escrow(
        &payer,
        &external,
        &token_id,
        &100,
        &String::from_str(&env, "contract-releaser"),
        &contract_id,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    assert!(payee_result.is_err());
    assert!(releaser_result.is_err());
    assert_eq!(asset.balance(&payer), 1_000);
}
