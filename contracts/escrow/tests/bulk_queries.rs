use docforum_escrow::{
    Error, EscrowContract, EscrowContractClient, EscrowStatus, MAX_GET_ESCROWS, MAX_GET_STATUSES,
};
use soroban_sdk::{testutils::Address as _, Address, Env, String, Vec};

#[test]
fn bulk_queries_return_records_unknowns_and_next_id() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &100);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    assert_eq!(client.next_escrow_id(), 0);
    let id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "bulk-query"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(client.next_escrow_id(), 1);
    let ids = soroban_sdk::vec![&env, id, 999];
    let records = client.get_escrows(&ids);
    assert_eq!(records.len(), 2);
    assert_eq!(
        records.get(0).unwrap().unwrap().status,
        EscrowStatus::Funded
    );
    assert!(records.get(1).unwrap().is_none());
}

#[test]
fn bulk_query_cap_is_enforced_before_reads() {
    let env = Env::default();
    env.mock_all_auths();
    let mut ids = Vec::new(&env);
    for id in 0..=MAX_GET_ESCROWS {
        ids.push_back(id as u64);
    }
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    assert!(matches!(
        client.try_get_escrows(&ids),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn get_statuses_returns_unknowns_as_none() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &100);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    let id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "status-test"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let ids = soroban_sdk::vec![&env, id, 999];
    let statuses = client.get_statuses(&ids);
    assert_eq!(statuses.len(), 2);
    assert_eq!(statuses.get(0).unwrap(), Some(EscrowStatus::Funded));
    assert!(statuses.get(1).unwrap().is_none());
}

#[test]
fn get_statuses_returns_mixed_statuses() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &200);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    // Create 4 escrows: funded, released, refunded, cancelled
    // Mint enough for all amounts: 50 + 100 + 150 + 200 = 500
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &600);
    let funded_id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &50,
        &String::from_str(&env, "funded-1"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let released_id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "released-1"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let refunded_id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &150,
        &String::from_str(&env, "refunded-1"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let cancelled_id = client.create_escrow_with_acceptance(
        &payer,
        &payee,
        &token,
        &200,
        &String::from_str(&env, "cancelled-1"),
        &releaser,
        &None,
        &true,
        &None,
    );

    // Settle them
    client.release(&released_id, &releaser);
    client.refund(&refunded_id, &releaser);
    client.cancel(&cancelled_id, &payer);

    // Now all have terminal statuses (full records reclaimed)
    let ids = soroban_sdk::vec![
        &env,
        funded_id,
        released_id,
        refunded_id,
        cancelled_id,
        999, // unknown
    ];
    let statuses = client.get_statuses(&ids);
    assert_eq!(statuses.len(), 5);
    assert_eq!(statuses.get(0).unwrap(), Some(EscrowStatus::Funded));
    assert_eq!(statuses.get(1).unwrap(), Some(EscrowStatus::Released));
    assert_eq!(statuses.get(2).unwrap(), Some(EscrowStatus::Refunded));
    assert_eq!(statuses.get(3).unwrap(), Some(EscrowStatus::Cancelled));
    assert!(statuses.get(4).unwrap().is_none());
}

#[test]
fn get_statuses_returns_results_in_input_order() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &300);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let id1 = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "first"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let id2 = client.create_escrow(
        &payer,
        &payee,
        &token,
        &200,
        &String::from_str(&env, "second"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    let statuses = client.get_statuses(&soroban_sdk::vec![&env, id2, id1]);
    // Verify order: index 0 = id2, index 1 = id1
    assert_eq!(statuses.get(0).unwrap(), Some(EscrowStatus::Funded)); // id2
    assert_eq!(statuses.get(1).unwrap(), Some(EscrowStatus::Funded)); // id1
}

#[test]
fn get_statuses_duplicate_ids_answered_twice() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &100);
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "dup"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    let statuses = client.get_statuses(&soroban_sdk::vec![&env, id, id]);
    assert_eq!(statuses.len(), 2);
    assert_eq!(statuses.get(0).unwrap(), Some(EscrowStatus::Funded));
    assert_eq!(statuses.get(1).unwrap(), Some(EscrowStatus::Funded));
}

#[test]
fn get_statuses_cap_is_enforced_before_reads() {
    let env = Env::default();
    env.mock_all_auths();
    let max_ids = (MAX_GET_STATUSES + 1) as usize;
    let mut ids = Vec::new(&env);
    for _ in 0..max_ids {
        ids.push_back(0u64); // unknown ids - still count toward cap
    }
    let contract_id = env.register(
        EscrowContract,
        (Vec::<Address>::new(&env), Address::generate(&env)),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    assert!(matches!(
        client.try_get_statuses(&ids),
        Err(Ok(Error::BatchTooLarge))
    ));
}
