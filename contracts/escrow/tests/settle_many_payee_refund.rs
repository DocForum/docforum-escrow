use docforum_escrow::{
    EscrowContract, EscrowContractClient, EscrowStatus, PayeeRefunded, SettleAction,
};
use soroban_sdk::{
    testutils::{Address as _, Events as _, MockAuth, MockAuthInvoke},
    IntoVal,
    Address, Env, Event, String, Vec,
};

#[path = "common/auth.rs"]
mod auth;

#[test]
fn settle_many_accepts_payee_voluntary_refund_and_emits_payee_event() {
    let env = Env::default();
    env.mock_all_auths(); // authorize fixture minting; replaced with exact call trees below
    let token_id = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token_id).mint(&payer, &100);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    // Set up auth for create_escrow.
    let create_transfer = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer",
        args: (payer.clone(), contract_id.clone(), 100i128).into_val(&env),
        sub_invokes: &[],
    };
    let create_sub_invokes = [create_transfer];
    let create_invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow",
        args: (
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            100i128,
            String::from_str(&env, "settle-many-payee-refund"),
            releaser.clone(),
            None::<u64>,
            false,
            None::<Address>,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &create_sub_invokes,
    };
    env.mock_auths(&[MockAuth {
        address: &payer,
        invoke: &create_invoke,
    }]);
    let escrow_id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &100,
        &String::from_str(&env, "settle-many-payee-refund"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    auth::assert_auth_tree(&env, &payer, &create_invoke);

    let mut ops = Vec::new(&env);
    ops.push_back((escrow_id, SettleAction::Refund));

    // Set up auth for settle_many.
    let mut refund_ops = Vec::new(&env);
    refund_ops.push_back((escrow_id, SettleAction::Refund));
    let settle_invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "settle_many",
        args: (payee.clone(), &refund_ops).into_val(&env),
        sub_invokes: &[],
    };
    env.mock_auths(&[MockAuth {
        address: &payee,
        invoke: &settle_invoke,
    }]);

    let results = client.settle_many(&payee, &ops);

    auth::assert_auth_tree(&env, &payee, &settle_invoke);

    assert_eq!(results.len(), 1);
    assert!(results.get(0).unwrap().is_ok());
    let expected = PayeeRefunded {
        escrow_id,
        payer: payer.clone(),
        payee: payee.clone(),
        amount: 100,
    };
    let contract_events = env.events().all().filter_by_contract(&contract_id);
    let events = contract_events.events();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1], expected.to_xdr(&env, &contract_id));
    assert_eq!(client.get_status(&escrow_id), EscrowStatus::Refunded);
    assert_eq!(
        soroban_sdk::token::TokenClient::new(&env, &token_id).balance(&payer),
        100
    );
}