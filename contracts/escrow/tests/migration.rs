use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus};
use soroban_sdk::{testutils::Address as _, token::StellarAssetClient, Address, Env, String, Vec};

fn deploy(env: &Env) -> (Address, EscrowContractClient<'_>, Address) {
    let admin = Address::generate(env);
    let id = env.register(EscrowContract, (Vec::<Address>::new(env), admin.clone()));
    (id.clone(), EscrowContractClient::new(env, &id), admin)
}

#[test]
fn funded_escrow_migrates_atomically_with_payer_and_releaser_consent() {
    let env = Env::default();
    env.mock_all_auths();
    let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = StellarAssetClient::new(&env, &token_id.address());
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    token.mint(&payer, &1_000);

    let (old_id, old, _) = deploy(&env);
    let (new_id, new, new_admin) = deploy(&env);
    new.allow_migration_source(&old_id);

    let old_escrow = old.create_escrow(
        &payer,
        &payee,
        &token_id.address(),
        &300,
        &String::from_str(&env, "migration-test"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(old_escrow, 0);
    let mut approvals = Vec::new(&env);
    approvals.push_back(releaser.clone());

    let imported = old.export_to(&old_escrow, &new_id, &payer, &approvals);
    assert_eq!(imported, 0);
    assert_eq!(token.balance(&old_id), 0);
    assert_eq!(token.balance(&new_id), 300);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(old.get_status(&old_escrow), EscrowStatus::Migrated);
    assert_eq!(
        old.get_migration_target(&old_escrow),
        Some((new_id.clone(), imported))
    );
    assert_eq!(new.get_status(&imported), EscrowStatus::Funded);
    let moved = new.get_escrow(&imported);
    assert_eq!(moved.payer, payer);
    assert_eq!(moved.payee, payee);
    assert_eq!(moved.amount, 300);
    assert_eq!(moved.releasers, approvals);
    assert_eq!(new_admin, new_admin);
}

#[test]
fn missing_releaser_consent_does_not_move_funds() {
    let env = Env::default();
    env.mock_all_auths();
    let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = StellarAssetClient::new(&env, &token_id.address());
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    token.mint(&payer, &500);
    let (old_id, old, _) = deploy(&env);
    let (new_id, new, _) = deploy(&env);
    new.allow_migration_source(&old_id);
    let id = old.create_escrow(
        &payer,
        &payee,
        &token_id.address(),
        &200,
        &String::from_str(&env, "consent"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let approvals = Vec::new(&env);
    assert_eq!(
        old.try_export_to(&id, &new_id, &payer, &approvals),
        Err(Ok(Error::ThresholdNotMet))
    );
    assert_eq!(token.balance(&old_id), 200);
    assert_eq!(token.balance(&new_id), 0);
    assert_eq!(old.get_status(&id), EscrowStatus::Funded);
}

#[test]
fn destination_rejects_unallowlisted_direct_import() {
    let env = Env::default();
    env.mock_all_auths();
    let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let (source_id, _, _) = deploy(&env);
    let (_, destination, _) = deploy(&env);
    let mut releasers = Vec::new(&env);
    releasers.push_back(releaser.clone());
    let mut payees = Vec::new(&env);
    payees.push_back(docforum_escrow::PayeeShare {
        payee: payee.clone(),
        basis_points: 10_000,
    });
    let data = docforum_escrow::EscrowData {
        payer,
        payee,
        token: token_id.address(),
        amount: 10,
        condition_ref: String::from_str(&env, "fake"),
        status: EscrowStatus::Funded,
        releasers,
        threshold: 1,
        refund_after: None,
        payees,
        notify_payee: false,
        requires_acceptance: false,
        accepted_at: None,
        refund_to: Address::generate(&env),
        release_not_before: None,
        fee_recipient: None,
        fee_bps: None,
        attester: None,
        spender: None,
    };
    assert_eq!(
        destination.try_import_from(&source_id, &0, &data),
        Err(Ok(Error::MigrationUnauthorized))
    );
}
