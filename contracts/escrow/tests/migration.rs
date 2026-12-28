use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String, Val, Vec,
};

struct Fixture<'a> {
    env: &'a Env,
    token_id: Address,
    token: TokenClient<'a>,
    payer: Address,
    payee: Address,
    releaser: Address,
    source_id: Address,
    source: EscrowContractClient<'a>,
    destination_id: Address,
    destination: EscrowContractClient<'a>,
    destination_admin: Address,
}

fn fixture(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let token = TokenClient::new(env, &token_id);
    let asset = StellarAssetClient::new(env, &token_id);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    asset.mint(&payer, &1_000);
    let source_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let destination_admin = Address::generate(env);
    let destination_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            destination_admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let destination = EscrowContractClient::new(env, &destination_id);
    destination.configure_migration_sources(
        &destination_admin,
        &Vec::from_array(env, [source_id.clone()]),
    );
    Fixture {
        env,
        token_id,
        token,
        payer,
        payee,
        releaser,
        source_id: source_id.clone(),
        source: EscrowContractClient::new(env, &source_id),
        destination_id: destination_id.clone(),
        destination,
        destination_admin,
    }
}

fn create(f: &Fixture<'_>) -> u64 {
    f.source.create_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &300,
        &String::from_str(f.env, "migration"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    )
}

#[test]
fn export_import_moves_a_live_escrow_with_both_consents() {
    let env = Env::default();
    let f = fixture(&env);
    let old_id = create(&f);
    let new_id = f.source.export_to(&old_id, &f.destination_id);
    let migrated = f.destination.get_escrow(&new_id);
    assert_eq!(migrated.amount, 300);
    assert_eq!(migrated.payer, f.payer);
    assert_eq!(f.token.balance(&f.source_id), 0);
    assert_eq!(f.token.balance(&f.destination_id), 300);
    assert_eq!(f.source.get_status(&old_id), EscrowStatus::Cancelled);
}

#[test]
fn untrusted_import_cannot_mint_an_escrow() {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &id);
    let source = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let data = docforum_escrow::EscrowData {
        payer: payer.clone(),
        payee: payee.clone(),
        token: Address::generate(&env),
        amount: 1,
        condition_ref: String::from_str(&env, "fake"),
        status: EscrowStatus::Funded,
        releasers: Vec::from_array(&env, [source.clone()]),
        threshold: 1,
        refund_after: None,
        payees: Vec::from_array(
            &env,
            [docforum_escrow::PayeeShare {
                payee,
                basis_points: 10_000,
            }],
        ),
        notify_payee: false,
        requires_acceptance: false,
        accepted_at: None,
        refund_to: payer,
        release_not_before: None,
        fee_recipient: None,
        fee_bps: None,
        attester: None,
        spender: None,
    };
    assert_eq!(
        client.try_import_from(&source, &data),
        Err(Ok(Error::MigrationInvalidSource))
    );
}

#[test]
fn pooled_escrows_are_not_migrated_by_the_ordinary_path() {
    let env = Env::default();
    let f = fixture(&env);
    env.ledger().set_timestamp(1);
    let id = f.source.create_pooled_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "pooled-migration"),
        &f.releaser,
        &1000,
    );
    assert_eq!(
        f.source.try_export_to(&id, &f.destination_id),
        Err(Ok(Error::MigrationNotAllowed))
    );
}

#[test]
fn milestone_escrows_are_not_migrated() {
    let env = Env::default();
    let f = fixture(&env);
    let id = f.source.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "milestones"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &Vec::from_array(&env, [40, 60]),
    );
    assert_eq!(
        f.source.try_export_to(&id, &f.destination_id),
        Err(Ok(Error::MigrationNotAllowed))
    );
    assert_eq!(f.token.balance(&f.source_id), 100);
}

#[test]
fn an_unrelated_pooled_escrow_with_the_same_id_does_not_block_an_import() {
    let env = Env::default();
    let f = fixture(&env);
    let old_id = create(&f);
    let pooled_id = f.destination.create_pooled_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &100,
        &String::from_str(&env, "unrelated"),
        &f.releaser,
        &1000,
    );
    assert_eq!(pooled_id, old_id);
    let new_id = f.source.export_to(&old_id, &f.destination_id);
    assert_ne!(new_id, pooled_id);
    assert_eq!(f.destination.get_escrow(&new_id).amount, 300);
}

#[test]
fn a_paused_destination_leaves_the_source_escrow_untouched() {
    let env = Env::default();
    let f = fixture(&env);
    let old_id = create(&f);
    f.destination.pause(&f.destination_admin);
    assert!(f.source.try_export_to(&old_id, &f.destination_id).is_err());
    assert_eq!(f.source.get_status(&old_id), EscrowStatus::Funded);
    assert_eq!(f.token.balance(&f.source_id), 300);
    assert_eq!(f.token.balance(&f.destination_id), 0);
}

#[test]
fn a_migrated_escrow_settles_once_and_only_on_the_new_deployment() {
    let env = Env::default();
    let f = fixture(&env);
    let old_id = create(&f);
    let new_id = f.source.export_to(&old_id, &f.destination_id);
    assert!(f.source.try_release(&old_id, &f.releaser).is_err());
    assert!(f.source.try_export_to(&old_id, &f.destination_id).is_err());
    f.destination.release(&new_id, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 300);
    assert_eq!(f.token.balance(&f.destination_id), 0);
}

#[test]
fn migration_sources_are_set_once_by_the_admin() {
    let env = Env::default();
    let f = fixture(&env);
    let sources = Vec::from_array(&env, [f.source_id.clone()]);
    assert_eq!(
        f.destination
            .try_configure_migration_sources(&f.destination_admin, &sources),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        f.source.try_configure_migration_sources(&f.payer, &sources),
        Err(Ok(Error::Unauthorized))
    );
}

#[test]
fn migration_requires_both_party_consents() {
    let env = Env::default();
    let f = fixture(&env);
    let old_id = create(&f);
    let args: Vec<Val> = (old_id, f.destination_id.clone()).into_val(&env);
    let invoke = MockAuthInvoke {
        contract: &f.source_id,
        fn_name: "export_to",
        args,
        sub_invokes: &[],
    };
    let payer = MockAuth {
        address: &f.payer,
        invoke: &invoke,
    };
    let releaser = MockAuth {
        address: &f.releaser,
        invoke: &invoke,
    };

    // Neither signature, or either one alone, moves nothing.
    for auths in [&[][..], &[payer.clone()][..], &[releaser.clone()][..]] {
        env.mock_auths(auths);
        assert!(f.source.try_export_to(&old_id, &f.destination_id).is_err());
        assert_eq!(f.source.get_status(&old_id), EscrowStatus::Funded);
        assert_eq!(f.token.balance(&f.source_id), 300);
        assert_eq!(f.token.balance(&f.destination_id), 0);
    }

    env.mock_auths(&[payer, releaser]);
    f.source.export_to(&old_id, &f.destination_id);
    assert_eq!(f.token.balance(&f.destination_id), 300);
}
