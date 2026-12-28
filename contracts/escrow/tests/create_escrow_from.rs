// Phase E5 tests — allowance-based funding via `create_escrow_from`
// (issue #116). Per AGENTS.md hard rule 2: contract logic changes need
// tests here in the same PR.

#![allow(clippy::missing_panics_doc)]

use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus};
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, IntoVal, String, Vec,
};

#[path = "common/auth.rs"]
mod auth;

fn setup_token<'a>(env: &Env) -> (Address, TokenClient<'a>, StellarAssetClient<'a>) {
    let admin = Address::generate(env);
    let contract_id = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &contract_id.address());
    let asset = StellarAssetClient::new(env, &contract_id.address());
    (contract_id.address(), token, asset)
}

fn deploy(env: &Env) -> Address {
    env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    )
}

#[test]
fn create_escrow_from_succeeds_with_sufficient_allowance() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    env.mock_all_auths();
    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &500, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition_ref = String::from_str(&env, "allowance-ref-1");

    let transfer_from_invoke = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer_from",
        args: (
            spender.clone(),
            payer.clone(),
            contract_id.clone(),
            300_i128,
        )
            .into_val(&env),
        sub_invokes: &[],
    };
    let create_invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow_from",
        args: (
            spender.clone(),
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            300_i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            false,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &[transfer_from_invoke],
    };

    // Only `spender` authorizes this call — `payer` does not sign.
    env.mock_auths(&[MockAuth {
        address: &spender,
        invoke: &create_invoke,
    }]);

    let escrow_id = client.create_escrow_from(
        &spender,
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
    );

    auth::assert_auth_tree(&env, &spender, &create_invoke);

    assert_eq!(escrow_id, 0);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&contract_id), 300);
    assert_eq!(token.allowance(&payer, &spender), 200);
    assert_eq!(client.get_status(&escrow_id), EscrowStatus::Funded);
    assert_eq!(client.solvency(&token_id), (300, 300));

    let record = client.get_escrow(&escrow_id);
    assert_eq!(record.payer, payer);
    assert_eq!(record.payee, payee);
    assert_eq!(record.token, token_id);
    assert_eq!(record.amount, 300);
    assert_eq!(record.condition_ref, condition_ref);
    assert_eq!(record.refund_to, payer);
    assert_eq!(record.spender, Some(spender));
}

#[test]
fn create_escrow_from_fails_with_insufficient_allowance() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.mock_all_auths();

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    asset.mint(&payer, &1_000);
    // Allowance (200) is strictly less than the requested amount (300).
    token.approve(&payer, &spender, &200, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    let res = client.try_create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "insufficient-allowance"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );

    assert_eq!(res, Err(Ok(Error::AllowanceExhausted)));
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(client.try_get_status(&0), Err(Ok(Error::NotFound)));
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.solvency(&token_id), (0, 0));
}

#[test]
fn create_escrow_from_fails_with_expired_allowance() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.mock_all_auths();

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    asset.mint(&payer, &1_000);
    // Grant a sufficient allowance that expires at ledger 150.
    token.approve(&payer, &spender, &500, &150);
    assert_eq!(token.allowance(&payer, &spender), 500);

    // Advance the ledger past `live_until_ledger`; SEP-41 treats expired
    // allowances as zero.
    env.ledger().set_sequence_number(151);
    assert_eq!(token.allowance(&payer, &spender), 0);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    let res = client.try_create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "expired-allowance"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );

    assert_eq!(res, Err(Ok(Error::AllowanceExhausted)));
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(client.try_get_status(&0), Err(Ok(Error::NotFound)));
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.balance(&contract_id), 0);
    assert_eq!(client.solvency(&token_id), (0, 0));
}

#[test]
fn create_escrow_from_spender_cannot_release_or_redirect_refund() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.ledger().set_timestamp(1_000);
    env.mock_all_auths();

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &1_000, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    // 1. Release path: spender has no authority to release; releaser pays payee.
    let id_release = client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "no-rights-release"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );
    assert_eq!(
        client.try_release(&id_release, &spender),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        client.try_refund(&id_release, &spender),
        Err(Ok(Error::Unauthorized))
    );
    client.release(&id_release, &releaser);
    assert_eq!(client.get_status(&id_release), EscrowStatus::Released);
    assert_eq!(token.balance(&payee), 300);
    assert_eq!(token.balance(&spender), 0);

    // 2. Releaser refund path: funds return to `payer`, never `spender`.
    let id_refund = client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &250,
        &String::from_str(&env, "no-rights-refund"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );
    assert_eq!(
        client.try_refund(&id_refund, &spender),
        Err(Ok(Error::Unauthorized))
    );
    client.refund(&id_refund, &releaser);
    assert_eq!(client.get_status(&id_refund), EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&spender), 0);

    // 3. Timeout refund path triggered by `spender`: funds still go to `payer`.
    let id_timeout = client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &200,
        &String::from_str(&env, "no-rights-timeout"),
        &releaser,
        &Some(2_000),
        &false,
        &None,
        &None,
    );
    env.ledger().set_timestamp(2_000);
    client.refund(&id_timeout, &spender);
    assert_eq!(client.get_status(&id_timeout), EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 700);
    assert_eq!(token.balance(&spender), 0);
}

#[test]
fn create_escrow_from_requires_only_spender_auth() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    env.mock_all_auths();
    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &400, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let condition_ref = String::from_str(&env, "spender-only-auth");

    let transfer_from_invoke = MockAuthInvoke {
        contract: &token_id,
        fn_name: "transfer_from",
        args: (
            spender.clone(),
            payer.clone(),
            contract_id.clone(),
            400_i128,
        )
            .into_val(&env),
        sub_invokes: &[],
    };
    let create_invoke = MockAuthInvoke {
        contract: &contract_id,
        fn_name: "create_escrow_from",
        args: (
            spender.clone(),
            payer.clone(),
            payee.clone(),
            token_id.clone(),
            400_i128,
            condition_ref.clone(),
            releaser.clone(),
            None::<u64>,
            false,
            None::<Address>,
            None::<u32>,
        )
            .into_val(&env),
        sub_invokes: &[transfer_from_invoke],
    };

    // Mock ONLY `spender`. If `payer.require_auth()` were called anywhere on
    // this path, the host would panic with an unauthorized invocation error.
    env.mock_auths(&[MockAuth {
        address: &spender,
        invoke: &create_invoke,
    }]);

    let escrow_id = client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &400,
        &condition_ref,
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );

    // `assert_auth_tree` verifies exactly one recorded signer (`spender`)
    // and its exact invocation tree, proving `payer` was never asked to sign.
    auth::assert_auth_tree(&env, &spender, &create_invoke);
    assert_eq!(client.get_escrow(&escrow_id).spender, Some(spender));
}

#[test]
#[should_panic(expected = "HostError: Error(Auth, InvalidAction)")]
fn create_escrow_from_fails_without_spender_auth() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);

    env.mock_all_auths();
    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &400, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    // Clear auth mocks: calling without `spender` authorization must fail.
    env.mock_auths(&[]);
    client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &400,
        &String::from_str(&env, "missing-spender-auth"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
    );
}

// The spender picks the releaser, so it may name itself. Even then a refund
// goes to `payer`: there is no `refund_to` argument to point elsewhere.
#[test]
fn create_escrow_from_refunds_payer_even_when_spender_is_releaser() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);
    env.mock_all_auths();

    let (token_id, token, asset) = setup_token(&env);
    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);

    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &300, &200);

    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);
    let id = client.create_escrow_from(
        &spender,
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "spender-is-releaser"),
        &spender,
        &None,
        &false,
        &None,
        &None,
    );
    assert_eq!(client.get_escrow(&id).refund_to, payer);

    client.refund(&id, &spender);
    assert_eq!(client.get_status(&id), EscrowStatus::Refunded);
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.balance(&spender), 0);
}

// Payers of recurring schedules grant an allowance to the escrow contract
// itself. Nobody may spend it by naming the contract as `spender`.
#[test]
fn create_escrow_from_cannot_use_an_allowance_granted_to_the_escrow_contract() {
    let env = Env::default();
    env.ledger().set_sequence_number(100);

    let (token_id, token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let attacker = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    env.mock_all_auths();
    asset.mint(&payer, &1_000);
    token.approve(&payer, &contract_id, &500, &200);

    // Real auth rules from here on: no signatures are supplied.
    env.mock_auths(&[]);
    assert!(client
        .try_create_escrow_from(
            &contract_id,
            &payer,
            &attacker,
            &token_id,
            &300,
            &String::from_str(&env, "contract-as-spender"),
            &attacker,
            &None,
            &false,
            &None,
            &None,
        )
        .is_err());
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(token.balance(&payer), 1_000);
    assert_eq!(token.allowance(&payer, &contract_id), 500);
}

// --- Malicious tokens for the `transfer_from` balance-delta check ---

#[contracttype]
#[derive(Clone)]
enum MockAllowanceKey {
    Balance(Address),
    Allowance(Address, Address),
}

fn mock_bal(env: &Env, id: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&MockAllowanceKey::Balance(id.clone()))
        .unwrap_or(0)
}

#[contract]
pub struct LyingAllowanceToken;

#[contractimpl]
impl LyingAllowanceToken {
    pub fn set_balance(env: Env, id: Address, amount: i128) {
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Balance(id), &amount);
    }

    pub fn set_allowance(env: Env, from: Address, spender: Address, amount: i128) {
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Allowance(from, spender), &amount);
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        mock_bal(&env, &id)
    }

    pub fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&MockAllowanceKey::Allowance(from, spender))
            .unwrap_or(0)
    }

    // The lie: reports success, moves nothing.
    pub fn transfer_from(
        _env: Env,
        _spender: Address,
        _from: Address,
        _to: Address,
        _amount: i128,
    ) {
    }
}

#[contract]
pub struct FeeOnTransferAllowanceToken;

#[contractimpl]
impl FeeOnTransferAllowanceToken {
    pub fn set_balance(env: Env, id: Address, amount: i128) {
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Balance(id), &amount);
    }

    pub fn set_allowance(env: Env, from: Address, spender: Address, amount: i128) {
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Allowance(from, spender), &amount);
    }

    pub fn balance(env: Env, id: Address) -> i128 {
        mock_bal(&env, &id)
    }

    pub fn allowance(env: Env, from: Address, spender: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&MockAllowanceKey::Allowance(from, spender))
            .unwrap_or(0)
    }

    // Debits full amount, delivers only 90%.
    pub fn transfer_from(env: Env, _spender: Address, from: Address, to: Address, amount: i128) {
        let from_bal = mock_bal(&env, &from);
        let to_bal = mock_bal(&env, &to);
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Balance(from), &(from_bal - amount));
        env.storage()
            .persistent()
            .set(&MockAllowanceKey::Balance(to), &(to_bal + amount * 9 / 10));
    }
}

#[test]
fn create_escrow_from_rejects_lying_and_short_delivering_tokens() {
    let env = Env::default();
    env.mock_all_auths();

    let spender = Address::generate(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let contract_id = deploy(&env);
    let client = EscrowContractClient::new(&env, &contract_id);

    // 1. Lying token: `transfer_from` succeeds without moving funds.
    let lying_id = env.register(LyingAllowanceToken, ());
    let lying = LyingAllowanceTokenClient::new(&env, &lying_id);
    lying.set_balance(&payer, &1_000);
    lying.set_allowance(&payer, &spender, &500);

    assert_eq!(
        client.try_create_escrow_from(
            &spender,
            &payer,
            &payee,
            &lying_id,
            &300,
            &String::from_str(&env, "lying-transfer-from"),
            &releaser,
            &None,
            &false,
            &None,
            &None,
        ),
        Err(Ok(Error::BalanceMismatch))
    );
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(client.solvency(&lying_id), (0, 0));

    // 2. Fee-on-transfer token: delivers 270 out of 300.
    let fee_id = env.register(FeeOnTransferAllowanceToken, ());
    let fee_token = FeeOnTransferAllowanceTokenClient::new(&env, &fee_id);
    fee_token.set_balance(&payer, &1_000);
    fee_token.set_allowance(&payer, &spender, &500);

    assert_eq!(
        client.try_create_escrow_from(
            &spender,
            &payer,
            &payee,
            &fee_id,
            &300,
            &String::from_str(&env, "short-transfer-from"),
            &releaser,
            &None,
            &false,
            &None,
            &None,
        ),
        Err(Ok(Error::BalanceMismatch))
    );
    assert_eq!(client.next_escrow_id(), 0);
    assert_eq!(fee_token.balance(&payer), 1_000);
    assert_eq!(fee_token.balance(&contract_id), 0);
    assert_eq!(client.solvency(&fee_id), (0, 0));
}
