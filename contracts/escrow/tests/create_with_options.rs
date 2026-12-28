// Issue #292: one additive creation entry point for every opt-in combination.
// `create_escrow_with_options` routes through `create_escrow_inner`, so the
// matrix below covers combinations that previously had no entry point and the
// rejection cases assert the same error codes as the legacy paths.

use docforum_escrow::{
    Error, EscrowContract, EscrowContractClient, EscrowOptions, EscrowStatus,
    MAX_CONDITION_REF_LEN, MAX_FEE_BPS, MAX_RELEASERS,
};
use soroban_sdk::{
    contract, contracterror, contractimpl,
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Vec,
};

const NOW: u64 = 1_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum HookError {
    Rejected = 1,
}

#[contract]
struct PayeeHook;

#[contractimpl]
impl PayeeHook {
    // The callback ABI the escrow invokes returns a Result.
    #[allow(clippy::unnecessary_wraps)]
    pub fn on_escrow_released(_env: Env, _escrow_id: u64, _amount: i128) -> Result<(), HookError> {
        Ok(())
    }
}

fn setup<'a>(env: &Env) -> (Address, TokenClient<'a>, StellarAssetClient<'a>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &contract_id.address());
    let asset = StellarAssetClient::new(env, &contract_id.address());
    (contract_id.address(), token, asset)
}

fn deploy(env: &Env) -> (Address, EscrowContractClient<'_>) {
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    (
        contract_id.clone(),
        EscrowContractClient::new(env, &contract_id),
    )
}

fn base_options(env: &Env, releaser: &Address) -> EscrowOptions {
    let mut releasers = Vec::new(env);
    releasers.push_back(releaser.clone());
    EscrowOptions {
        releasers,
        threshold: 1,
        refund_after: None,
        release_not_before: None,
        notify_payee: false,
        requires_acceptance: false,
        refund_to: None,
        fee_recipient: None,
        fee_bps: None,
    }
}

fn create(
    env: &Env,
    client: &EscrowContractClient<'_>,
    payer: &Address,
    payee: &Address,
    token: &Address,
    amount: i128,
    opts: EscrowOptions,
) -> Result<u64, Error> {
    match client.try_create_escrow_with_options(
        payer,
        payee,
        token,
        &amount,
        &String::from_str(env, "options-ref"),
        &opts,
    ) {
        Ok(Ok(id)) => Ok(id),
        Ok(Err(_)) => panic!("unexpected host error"),
        Err(Ok(error)) => Err(error),
        Err(Err(_)) => panic!("unexpected invocation error"),
    }
}

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    token: TokenClient<'a>,
    token_id: Address,
    contract_id: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
    other_releaser: Address,
    fee_recipient: Address,
    refund_to: Address,
}

fn fixture(env: &Env, amount: i128) -> Fixture<'_> {
    env.ledger().set_timestamp(NOW);
    env.mock_all_auths();
    let (token_id, token, asset) = setup(env);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    let other_releaser = Address::generate(env);
    let fee_recipient = Address::generate(env);
    let refund_to = Address::generate(env);
    asset.mint(&payer, &amount);
    let (contract_id, client) = deploy(env);
    Fixture {
        client,
        token,
        token_id,
        contract_id,
        payer,
        payee,
        releaser,
        other_releaser,
        fee_recipient,
        refund_to,
    }
}

// --- newly possible combinations ---

#[test]
fn quorum_with_protocol_fee_creates_and_settles() {
    let env = Env::default();
    let f = fixture(&env, 1_000);
    let mut opts = base_options(&env, &f.releaser);
    opts.releasers.push_back(f.other_releaser.clone());
    opts.threshold = 2;
    opts.fee_recipient = Some(f.fee_recipient.clone());
    opts.fee_bps = Some(250);

    let id = create(
        &env,
        &f.client,
        &f.payer,
        &f.payee,
        &f.token_id,
        1_000,
        opts,
    )
    .unwrap();
    let stored = f.client.get_escrow(&id);
    assert_eq!(stored.releasers.len(), 2);
    assert_eq!(stored.threshold, 2);
    assert_eq!(stored.fee_recipient, Some(f.fee_recipient.clone()));
    assert_eq!(stored.fee_bps, Some(250));

    let approvers = soroban_sdk::vec![&env, f.releaser.clone(), f.other_releaser.clone()];
    f.client.release_with_approvals(&id, &approvers);

    assert_eq!(f.token.balance(&f.fee_recipient), 25);
    assert_eq!(f.token.balance(&f.payee), 975);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
}

#[test]
fn acceptance_with_protocol_fee_requires_acceptance_then_releases() {
    let env = Env::default();
    let f = fixture(&env, 300);
    let mut opts = base_options(&env, &f.releaser);
    opts.requires_acceptance = true;
    opts.fee_recipient = Some(f.fee_recipient.clone());
    opts.fee_bps = Some(MAX_FEE_BPS);

    let id = create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 300, opts).unwrap();
    assert_eq!(
        f.client.try_release(&id, &f.releaser),
        Err(Ok(Error::AcceptanceRequired))
    );

    f.client.accept(&id, &f.payee);
    f.client.release(&id, &f.releaser);

    assert_eq!(f.token.balance(&f.fee_recipient), 30);
    assert_eq!(f.token.balance(&f.payee), 270);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
}

#[test]
fn acceptance_with_release_time_and_refund_to_creates_and_refunds() {
    let env = Env::default();
    let f = fixture(&env, 500);
    let mut opts = base_options(&env, &f.releaser);
    opts.requires_acceptance = true;
    opts.release_not_before = Some(NOW + 100);
    opts.refund_after = Some(NOW + 200);
    opts.refund_to = Some(f.refund_to.clone());

    let id = create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 500, opts).unwrap();
    let stored = f.client.get_escrow(&id);
    assert!(stored.requires_acceptance);
    assert_eq!(stored.release_not_before, Some(NOW + 100));
    assert_eq!(stored.refund_after, Some(NOW + 200));
    assert_eq!(stored.refund_to, f.refund_to);

    f.client.accept(&id, &f.payee);
    assert_eq!(
        f.client.try_release(&id, &f.releaser),
        Err(Ok(Error::ReleaseTooEarly))
    );

    env.ledger().set_timestamp(NOW + 100);
    f.client.refund(&id, &f.releaser);
    assert_eq!(f.token.balance(&f.refund_to), 500);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
}

#[test]
fn acceptance_with_release_time_releases_at_the_configured_time() {
    let env = Env::default();
    let f = fixture(&env, 500);
    let mut opts = base_options(&env, &f.releaser);
    opts.requires_acceptance = true;
    opts.release_not_before = Some(NOW + 100);
    opts.refund_after = Some(NOW + 200);

    let id = create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 500, opts).unwrap();
    f.client.accept(&id, &f.payee);
    assert_eq!(
        f.client.try_release(&id, &f.releaser),
        Err(Ok(Error::ReleaseTooEarly))
    );

    env.ledger().set_timestamp(NOW + 100);
    f.client.release(&id, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 500);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
}

#[test]
fn notify_payee_with_acceptance_runs_the_release_callback() {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &400);
    let (_, client) = deploy(&env);
    let hook = env.register(PayeeHook, ());

    let mut opts = base_options(&env, &releaser);
    opts.notify_payee = true;
    opts.requires_acceptance = true;
    let id = create(&env, &client, &payer, &hook, &token_id, 400, opts).unwrap();
    let stored = client.get_escrow(&id);
    assert!(stored.notify_payee);
    assert!(stored.requires_acceptance);
    assert_eq!(stored.payee, hook);

    assert_eq!(
        client.try_release(&id, &releaser),
        Err(Ok(Error::AcceptanceRequired))
    );
    client.accept(&id, &hook);
    client.release(&id, &releaser);
    assert_eq!(client.get_status(&id), EscrowStatus::Released);
}

#[test]
fn all_options_can_be_combined_in_one_creation() {
    let env = Env::default();
    let f = fixture(&env, 1_000);
    let mut opts = base_options(&env, &f.releaser);
    opts.releasers.push_back(f.other_releaser.clone());
    opts.threshold = 2;
    opts.refund_after = Some(NOW + 300);
    opts.release_not_before = Some(NOW + 100);
    opts.requires_acceptance = true;
    opts.refund_to = Some(f.refund_to.clone());
    opts.fee_recipient = Some(f.fee_recipient.clone());
    opts.fee_bps = Some(100);

    let id = create(
        &env,
        &f.client,
        &f.payer,
        &f.payee,
        &f.token_id,
        1_000,
        opts,
    )
    .unwrap();
    let stored = f.client.get_escrow(&id);
    assert_eq!(stored.releasers.len(), 2);
    assert_eq!(stored.threshold, 2);
    assert_eq!(stored.refund_after, Some(NOW + 300));
    assert_eq!(stored.release_not_before, Some(NOW + 100));
    assert!(stored.requires_acceptance);
    assert_eq!(stored.refund_to, f.refund_to);
    assert_eq!(stored.fee_recipient, Some(f.fee_recipient.clone()));
    assert_eq!(stored.fee_bps, Some(100));

    f.client.accept(&id, &f.payee);
    env.ledger().set_timestamp(NOW + 100);
    let approvers = soroban_sdk::vec![&env, f.releaser.clone(), f.other_releaser.clone()];
    f.client.release_with_approvals(&id, &approvers);
    assert_eq!(f.token.balance(&f.fee_recipient), 10);
    assert_eq!(f.token.balance(&f.payee), 990);
}

// --- rejection cases keep the legacy error codes ---

#[test]
fn rejects_release_time_after_refund_after() {
    let env = Env::default();
    let f = fixture(&env, 100);
    let mut opts = base_options(&env, &f.releaser);
    opts.refund_after = Some(NOW + 100);
    opts.release_not_before = Some(NOW + 101);

    assert_eq!(
        create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 100, opts),
        Err(Error::InvalidReleaseNotBefore)
    );
}

#[test]
fn rejects_release_time_in_the_past() {
    let env = Env::default();
    let f = fixture(&env, 100);
    let mut opts = base_options(&env, &f.releaser);
    opts.release_not_before = Some(NOW - 1);

    assert_eq!(
        create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 100, opts),
        Err(Error::InvalidReleaseNotBefore)
    );
}

#[test]
fn rejects_malformed_or_excessive_fee_pair() {
    let env = Env::default();
    let f = fixture(&env, 100);

    let mut missing_bps = base_options(&env, &f.releaser);
    missing_bps.fee_recipient = Some(f.fee_recipient.clone());
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            missing_bps
        ),
        Err(Error::InvalidFee)
    );

    let mut missing_recipient = base_options(&env, &f.releaser);
    missing_recipient.fee_bps = Some(1);
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            missing_recipient
        ),
        Err(Error::InvalidFee)
    );

    let mut too_large = base_options(&env, &f.releaser);
    too_large.fee_recipient = Some(f.fee_recipient.clone());
    too_large.fee_bps = Some(MAX_FEE_BPS + 1);
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            too_large
        ),
        Err(Error::InvalidFee)
    );

    let mut self_fee = base_options(&env, &f.releaser);
    self_fee.fee_recipient = Some(f.contract_id.clone());
    self_fee.fee_bps = Some(1);
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            self_fee
        ),
        Err(Error::InvalidFee)
    );
}

#[test]
fn rejects_invalid_releaser_sets() {
    let env = Env::default();
    let f = fixture(&env, 100);

    let mut empty = base_options(&env, &f.releaser);
    empty.releasers = Vec::new(&env);
    assert_eq!(
        create(&env, &f.client, &f.payer, &f.payee, &f.token_id, 100, empty),
        Err(Error::InvalidThreshold)
    );

    let mut zero_threshold = base_options(&env, &f.releaser);
    zero_threshold.threshold = 0;
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            zero_threshold
        ),
        Err(Error::InvalidThreshold)
    );

    let mut duplicate = base_options(&env, &f.releaser);
    duplicate.releasers.push_back(f.releaser.clone());
    duplicate.threshold = 2;
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            duplicate
        ),
        Err(Error::DuplicateReleaser)
    );

    let mut contract_releaser = base_options(&env, &f.releaser);
    contract_releaser.releasers.push_back(f.contract_id.clone());
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            contract_releaser
        ),
        Err(Error::InvalidReleaser)
    );

    let mut too_many = base_options(&env, &f.releaser);
    for _ in 1..=MAX_RELEASERS {
        too_many.releasers.push_back(Address::generate(&env));
    }
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            too_many
        ),
        Err(Error::TooManyReleasers)
    );
}

#[test]
fn rejects_invalid_amount_condition_ref_refund_after_and_refund_to() {
    let env = Env::default();
    let f = fixture(&env, 100);

    let opts = base_options(&env, &f.releaser);
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            0,
            opts.clone()
        ),
        Err(Error::InvalidAmount)
    );

    let long_ref = String::from_str(&env, &"r".repeat(MAX_CONDITION_REF_LEN as usize + 1));
    assert_eq!(
        f.client.try_create_escrow_with_options(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &long_ref,
            &opts,
        ),
        Err(Ok(Error::ConditionRefTooLong))
    );

    let mut past_refund = base_options(&env, &f.releaser);
    past_refund.refund_after = Some(NOW);
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            past_refund
        ),
        Err(Error::InvalidRefundAfter)
    );

    let mut self_refund = base_options(&env, &f.releaser);
    self_refund.refund_to = Some(f.contract_id.clone());
    assert_eq!(
        create(
            &env,
            &f.client,
            &f.payer,
            &f.payee,
            &f.token_id,
            100,
            self_refund
        ),
        Err(Error::InvalidRefundTo)
    );
}

#[test]
fn creation_still_honors_pause_and_token_allowlist() {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    env.mock_all_auths();
    let (token_id, _token, asset) = setup(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let pause_admin = Address::generate(&env);
    asset.mint(&payer, &100);

    let paused_contract = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            pause_admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let paused = EscrowContractClient::new(&env, &paused_contract);
    paused.pause(&pause_admin);
    let opts = base_options(&env, &releaser);
    assert_eq!(
        paused.try_create_escrow_with_options(
            &payer,
            &payee,
            &token_id,
            &100,
            &String::from_str(&env, "options-ref"),
            &opts,
        ),
        Err(Ok(Error::Paused))
    );

    let other_token = Address::generate(&env);
    let mut allowlist = Vec::new(&env);
    allowlist.push_back(other_token);
    let restricted_contract = env.register(
        EscrowContract,
        (
            allowlist,
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let restricted = EscrowContractClient::new(&env, &restricted_contract);
    assert_eq!(
        restricted.try_create_escrow_with_options(
            &payer,
            &payee,
            &token_id,
            &100,
            &String::from_str(&env, "options-ref"),
            &opts,
        ),
        Err(Ok(Error::DisallowedToken))
    );
}
