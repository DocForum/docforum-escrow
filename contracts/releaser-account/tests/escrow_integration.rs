use docforum_escrow::{EscrowContract, EscrowContractClient, EscrowStatus};
use docforum_releaser_account::{
    Error as AccountError, ReleaserAccount, ReleaserAccountClient, SignerSignature,
};
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
};
use soroban_sdk::{
    testutils::{Address as _, Deployer as _, Ledger as _, MockAuth, MockAuthInvoke},
    token,
    xdr::{
        Hash as XdrHash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs,
        Limits, ScAddress, ScSymbol, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, VecM, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, String, TryFromVal, Val, Vec,
};

#[test]
fn custom_account_can_be_configured_as_escrow_releaser() {
    let env = Env::default();
    env.mock_all_auths();

    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token = token::StellarAssetClient::new(&env, &token_id.address());
    let token_client = token::Client::new(&env, &token_id.address());
    token.mint(&payer, &500);

    let escrow_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let escrow = EscrowContractClient::new(&env, &escrow_id);
    let signer_key = soroban_sdk::BytesN::from_array(&env, &[7; 32]);
    let signers: Vec<soroban_sdk::BytesN<32>> = Vec::from_array(&env, [signer_key]);
    let releaser_id = env.register(
        ReleaserAccount,
        (&escrow_id, &signers, &1u32, &3u32, &10u32),
    );
    let id = escrow.create_escrow(
        &payer,
        &payee,
        &token_id.address(),
        &250,
        &String::from_str(&env, "contract account test"),
        &releaser_id,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let replacement = Address::generate(&env);
    let rotate = MockAuthInvoke {
        contract: &escrow_id,
        fn_name: "rotate_releaser",
        args: (id, releaser_id.clone(), replacement.clone()).into_val(&env),
        sub_invokes: &[],
    };
    // Rotation requires both the custom releaser account and the payer.
    env.mock_auths(&[
        MockAuth {
            address: &releaser_id,
            invoke: &rotate,
        },
        MockAuth {
            address: &payer,
            invoke: &rotate,
        },
    ]);
    escrow.rotate_releaser(&id, &releaser_id, &replacement);

    env.mock_all_auths();
    escrow.release(&id, &replacement);

    assert_eq!(token_client.balance(&payee), 250);
    assert_eq!(escrow.get_status(&id), EscrowStatus::Released);
}

#[test]
fn custom_account_can_be_one_member_of_a_quorum() {
    let env = Env::default();
    env.mock_all_auths();

    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let asset = token::StellarAssetClient::new(&env, &token_id.address());
    let token_client = token::Client::new(&env, &token_id.address());
    asset.mint(&payer, &500);

    let escrow_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let escrow = EscrowContractClient::new(&env, &escrow_id);
    let signer_key = soroban_sdk::BytesN::from_array(&env, &[8; 32]);
    let signers: Vec<soroban_sdk::BytesN<32>> = Vec::from_array(&env, [signer_key]);
    let account = env.register(
        ReleaserAccount,
        (&escrow_id, &signers, &1u32, &3u32, &10u32),
    );
    let plain_releaser = Address::generate(&env);
    let third_releaser = Address::generate(&env);
    let releasers = Vec::from_array(
        &env,
        [account.clone(), plain_releaser.clone(), third_releaser],
    );
    let id = escrow.create_escrow_with_releasers(
        &payer,
        &payee,
        &token_id.address(),
        &250,
        &String::from_str(&env, "mixed quorum test"),
        &releasers,
        &2,
        &None,
        &false,
        &None,
    );

    let approvers = Vec::from_array(&env, [account, plain_releaser]);
    escrow.release_with_approvals(&id, &approvers);

    assert_eq!(token_client.balance(&payee), 250);
    assert_eq!(escrow.get_status(&id), EscrowStatus::Released);
}

#[test]
fn custom_account_can_authorize_settle_many() {
    let env = Env::default();
    env.mock_all_auths();

    let payer = Address::generate(&env);
    let payee1 = Address::generate(&env);
    let payee2 = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin);
    let token = token::StellarAssetClient::new(&env, &token_id.address());
    let token_client = token::Client::new(&env, &token_id.address());
    token.mint(&payer, &1000);

    let escrow_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let escrow = EscrowContractClient::new(&env, &escrow_id);
    let signer_key = soroban_sdk::BytesN::from_array(&env, &[7; 32]);
    let signers: Vec<soroban_sdk::BytesN<32>> = Vec::from_array(&env, [signer_key]);
    let releaser_id = env.register(
        ReleaserAccount,
        (&escrow_id, &signers, &1u32, &10u32, &10u32),
    );
    let releaser = ReleaserAccountClient::new(&env, &releaser_id);

    let id1 = escrow.create_escrow(
        &payer,
        &payee1,
        &token_id.address(),
        &200,
        &String::from_str(&env, "batch test 1"),
        &releaser_id,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    let id2 = escrow.create_escrow(
        &payer,
        &payee2,
        &token_id.address(),
        &300,
        &String::from_str(&env, "batch test 2"),
        &releaser_id,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    let ops = soroban_sdk::vec![
        &env,
        (id1, docforum_escrow::SettleAction::Release),
        (id2, docforum_escrow::SettleAction::Refund),
    ];

    let results = escrow.settle_many(&releaser_id, &ops);
    assert_eq!(results.len(), 2);
    assert_eq!(token_client.balance(&payee1), 200);
    assert_eq!(token_client.balance(&payer), 800);
    assert_eq!(releaser.escrow(), escrow_id);
}

// ---------------------------------------------------------------------------
// Enforced-auth helpers.
//
// `mock_all_auths` never runs a custom account's `__check_auth`, so the tests
// below sign real Soroban authorization entries and install them with
// `Env::set_auths`. The host then calls the account's `__check_auth` with the
// escrow's real auth tree, which is what these tests are meant to exercise.
// ---------------------------------------------------------------------------

const ACCOUNT_SEED: u8 = 7;

/// A payer that is a custom account approving anything it is asked to sign.
/// It still has to appear in the auth tree: the host refuses the call unless
/// an entry for it is supplied, so the escrow's "payer must co-sign" rule is
/// exercised for real. (A classic account would need a trustline in the test
/// ledger just to hold the token.)
#[contract]
struct ApprovingPayer;

#[contractimpl]
impl CustomAccountInterface for ApprovingPayer {
    type Signature = Vec<Val>;
    type Error = soroban_sdk::Error;

    fn __check_auth(
        _env: Env,
        _payload: Hash<32>,
        _signature: Self::Signature,
        _contexts: Vec<Context>,
    ) -> Result<(), soroban_sdk::Error> {
        Ok(())
    }
}

fn signing_key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn public_key(env: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &key.verifying_key().to_bytes())
}

fn sc_address(env: &Env, address: &Address) -> ScAddress {
    match ScVal::try_from_val(env, &address.to_val()).unwrap() {
        ScVal::Address(a) => a,
        other => panic!("not an address: {other:?}"),
    }
}

/// Builds an entry for `signer_address` authorizing `contract.fn_name(args)` and
/// signs the host's payload with every key in `keys`. The same signature shape
/// (`Vec<{public_key, signature}>`) serves both the releaser account and a
/// classic account.
fn signed_entry(
    env: &Env,
    signer_address: &Address,
    keys: &[&SigningKey],
    contract: &Address,
    fn_name: &str,
    args: Vec<Val>,
    nonce: i64,
) -> SorobanAuthorizationEntry {
    let expiration = env.ledger().sequence() + 1_000;
    let args_xdr: std::vec::Vec<ScVal> = args
        .iter()
        .map(|v| ScVal::try_from_val(env, &v).unwrap())
        .collect();
    let invocation = SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: sc_address(env, contract),
            function_name: ScSymbol(fn_name.try_into().unwrap()),
            args: args_xdr.try_into().unwrap(),
        }),
        sub_invocations: VecM::default(),
    };
    let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: XdrHash(env.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: expiration,
        invocation: invocation.clone(),
    });
    let bytes = preimage.to_xdr(Limits::none()).unwrap();
    let payload = env
        .crypto()
        .sha256(&Bytes::from_slice(env, &bytes))
        .to_array();

    let mut signatures: Vec<SignerSignature> = Vec::new(env);
    for key in keys {
        signatures.push_back(SignerSignature {
            public_key: public_key(env, key),
            signature: BytesN::from_array(env, &key.sign(&payload).to_bytes()),
        });
    }
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: sc_address(env, signer_address),
            nonce,
            signature_expiration_ledger: expiration,
            signature: ScVal::try_from_val(env, &signatures.to_val()).unwrap(),
        }),
        root_invocation: invocation,
    }
}

struct Fixture {
    env: Env,
    escrow_id: Address,
    escrow: EscrowContractClient<'static>,
    account: Address,
    token: Address,
    payer: Address,
    payee: Address,
    key: SigningKey,
    nonce: i64,
}

impl Fixture {
    /// Real escrow contract plus a releaser account with the given cap/window.
    /// Setup runs under `mock_all_auths`; each test then switches to enforced
    /// auth with `set_auths` for the call under test.
    fn new(cap: u32, window_ledgers: u32, approving_payer: bool) -> Self {
        let env = Env::default();
        env.mock_all_auths();
        let payer = if approving_payer {
            env.register(ApprovingPayer, ())
        } else {
            Address::generate(&env)
        };
        let token_id = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let escrow_id = env.register(
            EscrowContract,
            (
                Vec::<Address>::new(&env),
                Address::generate(&env),
                soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
            ),
        );
        let escrow = EscrowContractClient::new(&env, &escrow_id);
        let key = signing_key(ACCOUNT_SEED);
        let signers: Vec<BytesN<32>> = Vec::from_array(&env, [public_key(&env, &key)]);
        let account = env.register(
            ReleaserAccount,
            (&escrow_id, &signers, &1u32, &cap, &window_ledgers),
        );
        token::StellarAssetClient::new(&env, &token_id.address()).mint(&payer, &10_000);
        Fixture {
            payee: Address::generate(&env),
            token: token_id.address(),
            env,
            escrow_id,
            escrow,
            account,
            payer,
            key,
            nonce: 0,
        }
    }

    fn fund(&self, escrow_id: &Address, amount: i128) -> u64 {
        EscrowContractClient::new(&self.env, escrow_id).create_escrow(
            &self.payer,
            &self.payee,
            &self.token,
            &amount,
            &String::from_str(&self.env, "integration"),
            &self.account,
            &None,
            &false,
            &None,
            &None,
            &None,
        )
    }

    fn balance(&self, who: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(who)
    }

    fn next_nonce(&mut self) -> i64 {
        self.nonce += 1;
        self.nonce
    }

    /// Account-signed entry for `fn_name(id, account)` on `contract`.
    fn account_entry(
        &mut self,
        contract: &Address,
        fn_name: &str,
        id: u64,
    ) -> SorobanAuthorizationEntry {
        let nonce = self.next_nonce();
        signed_entry(
            &self.env,
            &self.account,
            &[&self.key],
            contract,
            fn_name,
            soroban_sdk::vec![
                &self.env,
                id.into_val(&self.env),
                self.account.clone().into_val(&self.env)
            ],
            nonce,
        )
    }
}

/// Runs `call` and asserts it panics because the custom account rejected the
/// authorization with `expected`. `try_*` clients flatten failures raised in
/// `__check_auth` to `Abort`, so the account's own error code is read from the
/// host error the failing call reports.
fn assert_account_error(call: impl FnOnce(), expected: AccountError) {
    let payload = std::panic::catch_unwind(std::panic::AssertUnwindSafe(call))
        .expect_err("the call should have been rejected");
    let message = payload
        .downcast_ref::<std::string::String>()
        .cloned()
        .or_else(|| payload.downcast_ref::<&str>().map(|s| s.to_string()))
        .unwrap_or_default();
    let code = format!("Error(Contract, #{})", expected as u32);
    assert!(
        message.contains(&code),
        "expected account error {expected:?} ({code}), got: {message}"
    );
}

#[test]
fn account_can_refund_a_funded_escrow_through_the_real_escrow() {
    let mut f = Fixture::new(10, 10, false);
    let id = f.fund(&f.escrow_id.clone(), 250);
    assert_eq!(f.balance(&f.payer), 9_750);

    let entry = f.account_entry(&f.escrow_id.clone(), "refund", id);
    f.env.set_auths(&[entry]);
    f.escrow.refund(&id, &f.account);

    assert_eq!(f.escrow.get_status(&id), EscrowStatus::Refunded);
    assert_eq!(f.balance(&f.payer), 10_000);
    assert_eq!(f.balance(&f.payee), 0);
}

#[test]
fn rotate_releaser_hands_the_escrow_over_and_locks_the_account_out() {
    let mut f = Fixture::new(10, 10, true);
    let id = f.fund(&f.escrow_id.clone(), 250);
    let new_releaser = Address::generate(&f.env);

    // Rotation needs the account (as current releaser) and the payer.
    let account_nonce = f.next_nonce();
    let payer_nonce = f.next_nonce();
    let args = || {
        soroban_sdk::vec![
            &f.env,
            id.into_val(&f.env),
            f.account.clone().into_val(&f.env),
            new_releaser.clone().into_val(&f.env)
        ]
    };
    let account_entry = signed_entry(
        &f.env,
        &f.account,
        &[&f.key],
        &f.escrow_id,
        "rotate_releaser",
        args(),
        account_nonce,
    );
    let payer_entry = signed_entry(
        &f.env,
        &f.payer,
        &[],
        &f.escrow_id,
        "rotate_releaser",
        args(),
        payer_nonce,
    );
    f.env.set_auths(&[account_entry, payer_entry]);
    f.escrow.rotate_releaser(&id, &f.account, &new_releaser);
    assert_eq!(
        f.escrow.get_escrow(&id).releasers.get(0).unwrap(),
        new_releaser
    );

    // The account is no longer the releaser: its signed release is refused by
    // the escrow even though the account itself still authorizes it.
    let entry = f.account_entry(&f.escrow_id.clone(), "release", id);
    f.env.set_auths(&[entry]);
    assert!(f.escrow.try_release(&id, &f.account).is_err());
    assert_eq!(f.escrow.get_status(&id), EscrowStatus::Funded);
    assert_eq!(f.balance(&f.payee), 0);

    // The new releaser can release.
    f.env.mock_all_auths();
    f.escrow.release(&id, &new_releaser);
    assert_eq!(f.escrow.get_status(&id), EscrowStatus::Released);
    assert_eq!(f.balance(&f.payee), 250);
}

#[test]
fn rate_limit_cap_blocks_a_third_release_until_the_window_rolls() {
    // Cap of two operations per 10-ledger window.
    let mut f = Fixture::new(2, 10, false);
    f.env.ledger().set_sequence_number(1); // window 0 covers ledgers 1..=10
    let escrow_id = f.escrow_id.clone();
    let ids: std::vec::Vec<u64> = (0..3).map(|_| f.fund(&escrow_id, 100)).collect();

    for id in &ids[..2] {
        let entry = f.account_entry(&f.escrow_id.clone(), "release", *id);
        f.env.set_auths(&[entry]);
        f.escrow.release(id, &f.account);
    }
    assert_eq!(f.balance(&f.payee), 200);

    // Third release in the same window: the account refuses with RateLimited.
    let entry = f.account_entry(&f.escrow_id.clone(), "release", ids[2]);
    f.env.set_auths(&[entry]);
    assert_account_error(
        || f.escrow.release(&ids[2], &f.account),
        AccountError::RateLimited,
    );
    assert_eq!(f.escrow.get_status(&ids[2]), EscrowStatus::Funded);
    assert_eq!(f.balance(&f.payee), 200);

    // Once the window rolls, the same release goes through.
    f.env.ledger().set_sequence_number(11);
    let entry = f.account_entry(&f.escrow_id.clone(), "release", ids[2]);
    f.env.set_auths(&[entry]);
    f.escrow.release(&ids[2], &f.account);
    assert_eq!(f.escrow.get_status(&ids[2]), EscrowStatus::Released);
    assert_eq!(f.balance(&f.payee), 300);
}

#[test]
fn account_refuses_to_authorize_a_call_on_a_different_escrow_contract() {
    let mut f = Fixture::new(10, 10, false);
    let other_id = f.env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&f.env),
            Address::generate(&f.env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&f.env),
        ),
    );
    let other = EscrowContractClient::new(&f.env, &other_id);
    let other_escrow = f.fund(&other_id, 250);
    let configured_escrow = f.fund(&f.escrow_id.clone(), 250);

    // A correctly signed release on the *other* escrow is rejected by
    // `__check_auth`, because the account is bound to its configured escrow.
    let entry = f.account_entry(&other_id, "release", other_escrow);
    f.env.set_auths(&[entry]);
    assert_account_error(
        || other.release(&other_escrow, &f.account),
        AccountError::UnauthorizedContext,
    );
    assert_eq!(other.get_status(&other_escrow), EscrowStatus::Funded);
    assert_eq!(f.balance(&f.payee), 0);

    // Control: the same signer and shape on the configured escrow works.
    let entry = f.account_entry(&f.escrow_id.clone(), "release", configured_escrow);
    f.env.set_auths(&[entry]);
    f.escrow.release(&configured_escrow, &f.account);
    assert_eq!(f.balance(&f.payee), 250);
    assert_eq!(
        f.escrow.get_status(&configured_escrow),
        EscrowStatus::Released
    );
}

#[test]
fn real_release_renews_releaser_instance_ttl_and_reports_budget() {
    let mut f = Fixture::new(10, 10, false);
    f.env.set_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let id = f.fund(&f.escrow_id.clone(), 250);
    let initial_ttl = f.env.deployer().get_contract_instance_ttl(&f.account);
    assert!(initial_ttl > 1);
    f.env
        .ledger()
        .set_sequence_number(f.env.ledger().sequence() + initial_ttl - 1);
    let before = f.env.deployer().get_contract_instance_ttl(&f.account);
    assert_eq!(before, 1);

    let entry = f.account_entry(&f.escrow_id.clone(), "release", id);
    f.env.set_auths(&[entry]);
    f.env.cost_estimate().budget().reset_default();
    f.escrow.release(&id, &f.account);
    let budget = f.env.cost_estimate().budget();
    println!(
        "Near-expiry signed release: CPU instructions={}, memory bytes={}",
        budget.cpu_instruction_cost(),
        budget.memory_bytes_cost()
    );

    let after = f.env.deployer().get_contract_instance_ttl(&f.account);
    let target = docforum_escrow::INSTANCE_EXTEND_TO.min(f.env.storage().max_ttl());
    assert_eq!(after, target);
    assert_eq!(f.escrow.get_status(&id), EscrowStatus::Released);
    assert_eq!(f.balance(&f.payee), 250);
}
