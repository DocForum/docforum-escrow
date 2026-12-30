use docforum_escrow::{
    Error, EscrowContract, EscrowContractClient, EscrowStatus, MAX_GET_ESCROWS, MAX_GET_STATUSES,
};
use soroban_sdk::{
    testutils::{Address as _, Events as _},
    xdr::{Limits, ToXdr, WriteXdr},
    Address, Env, String, Vec,
};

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
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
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
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    assert!(matches!(
        client.try_get_escrows(&ids),
        Err(Ok(Error::BatchTooLarge))
    ));
}

#[test]
fn get_statuses_returns_mixed_reclaimed_unknown_and_duplicate_ids_in_order() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token).mint(&payer, &1_000);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    // Empty input returns an empty vector.
    assert!(client.get_statuses(&Vec::new(&env)).is_empty());

    let funded_id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "funded"),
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
        &String::from_str(&env, "released"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    client.release(&released_id, &releaser);

    let refunded_id = client.create_escrow(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "refunded"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    client.refund(&refunded_id, &releaser);

    let cancelled_id = client.create_escrow_with_acceptance(
        &payer,
        &payee,
        &token,
        &100,
        &String::from_str(&env, "cancelled"),
        &releaser,
        &None,
        &true,
        &None,
    );
    client.cancel(&cancelled_id, &payer);

    let unknown_id = 999u64;

    // Settled escrows have their full records reclaimed (ADR 0013), so
    // `get_escrows` cannot tell them apart from an unknown id.
    let settled_and_unknown =
        soroban_sdk::vec![&env, released_id, refunded_id, cancelled_id, unknown_id];
    let records = client.get_escrows(&settled_and_unknown);
    assert!(records.iter().all(|record| record.is_none()));

    // Non-monotonic input with duplicates: results preserve input order and
    // duplicate ids are answered at every position.
    let ids = soroban_sdk::vec![
        &env,
        unknown_id,
        released_id,
        funded_id,
        refunded_id,
        cancelled_id,
        released_id,
        unknown_id,
        funded_id,
    ];
    let statuses = client.get_statuses(&ids);
    assert_eq!(statuses.len(), ids.len());

    let expected = [
        None,
        Some(EscrowStatus::Released),
        Some(EscrowStatus::Funded),
        Some(EscrowStatus::Refunded),
        Some(EscrowStatus::Cancelled),
        Some(EscrowStatus::Released),
        None,
        Some(EscrowStatus::Funded),
    ];
    for (i, want) in expected.iter().enumerate() {
        let index = u32::try_from(i).unwrap();
        let got = statuses.get(index).unwrap();
        assert_eq!(got, *want);

        // Cross-check every position against single-id `get_status`.
        let id = ids.get(index).unwrap();
        match client.try_get_status(&id) {
            Ok(Ok(status)) => assert_eq!(got, Some(status)),
            Err(Ok(Error::NotFound)) => assert_eq!(got, None),
            other => panic!("unexpected get_status({id}) result: {other:?}"),
        }
    }
}

#[test]
fn get_statuses_cap_boundary_and_mainnet_limits() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    soroban_sdk::token::StellarAssetClient::new(&env, &token)
        .mint(&payer, &(i128::from(MAX_GET_STATUSES) * 100));
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let mut ids = Vec::new(&env);
    for i in 0..MAX_GET_STATUSES {
        let id = client.create_escrow(
            &payer,
            &payee,
            &token,
            &100,
            &String::from_str(&env, "cap-test"),
            &releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
        );
        // Settle half so the cap test exercises both live and reclaimed ids.
        if i % 2 == 0 {
            client.release(&id, &releaser);
        }
        ids.push_back(id);
    }

    // Exactly at the cap succeeds and fits within Mainnet's read-only limits.
    env.cost_estimate().budget().reset_tracker();
    let statuses = client.get_statuses(&ids);
    assert_eq!(statuses.len(), MAX_GET_STATUSES);
    for i in 0..MAX_GET_STATUSES {
        let expected = if i % 2 == 0 {
            Some(EscrowStatus::Released)
        } else {
            Some(EscrowStatus::Funded)
        };
        assert_eq!(statuses.get(i).unwrap(), expected);
    }
    let resources = env.cost_estimate().resources();
    assert!(
        resources.memory_read_entries <= 400,
        "footprint {} entries exceeds Mainnet 400-entry limit",
        resources.memory_read_entries
    );
    let events_bytes: usize = env
        .events()
        .all()
        .events()
        .iter()
        .map(|event| event.to_xdr(Limits::none()).unwrap().len())
        .sum();
    let return_bytes = statuses.to_xdr(&env).len() as usize;
    assert_eq!(events_bytes, 0);
    assert!(
        events_bytes + return_bytes <= 16_384 * 85 / 100,
        "events {events_bytes} + return {return_bytes} bytes"
    );

    // One past the cap fails with BatchTooLarge before any status read.
    ids.push_back(u64::from(MAX_GET_STATUSES));
    env.cost_estimate().budget().reset_tracker();
    assert_eq!(client.try_get_statuses(&ids), Err(Ok(Error::BatchTooLarge)));
    let over_cap_resources = env.cost_estimate().resources();
    assert!(
        over_cap_resources.memory_read_entries < MAX_GET_STATUSES,
        "over-cap call read {} entries before rejecting",
        over_cap_resources.memory_read_entries
    );
}
