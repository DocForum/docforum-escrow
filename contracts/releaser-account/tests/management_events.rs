use docforum_releaser_account::{
    ManagementAction, ReleaserAccount, ReleaserAccountClient, SignerSignature,
};
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Events},
    vec, BytesN, Env,
};

fn key(env: &Env, seed: u8) -> (SigningKey, BytesN<32>) {
    let signing = SigningKey::from_bytes(&[seed; 32]);
    let public = BytesN::from_array(env, &signing.verifying_key().to_bytes());
    (signing, public)
}

fn signed(
    client: &ReleaserAccountClient,
    env: &Env,
    key: &SigningKey,
    public: &BytesN<32>,
    action: &ManagementAction,
) -> SignerSignature {
    let digest = client.management_payload(action);
    SignerSignature {
        public_key: public.clone(),
        signature: BytesN::from_array(env, &key.sign(&digest.to_array()).to_bytes()),
    }
}

#[test]
fn successful_management_actions_each_emit_one_event_and_failures_emit_none() {
    let env = Env::default();
    let escrow = soroban_sdk::Address::generate(&env);
    let (one, one_public) = key(&env, 61);
    let (two, two_public) = key(&env, 62);
    let (three, three_public) = key(&env, 63);
    let account = env.register(
        ReleaserAccount,
        (
            &escrow,
            &vec![&env, one_public.clone(), two_public.clone()],
            &1u32,
            &5u32,
            &10u32,
        ),
    );
    let client = ReleaserAccountClient::new(&env, &account);
    let mut event_count = env.events().all().events().len();

    let add = ManagementAction::AddSigner(three_public.clone());
    let bad_signature = signed(&client, &env, &three, &three_public, &add);
    assert!(client.try_manage(&add, &vec![&env, bad_signature]).is_err());
    assert_eq!(env.events().all().events().len(), event_count);

    client.manage(
        &add,
        &vec![&env, signed(&client, &env, &one, &one_public, &add)],
    );
    assert_eq!(env.events().all().events().len(), event_count + 1);
    event_count += 1;

    let remove = ManagementAction::RemoveSigner(three_public);
    client.manage(
        &remove,
        &vec![&env, signed(&client, &env, &one, &one_public, &remove)],
    );
    assert_eq!(env.events().all().events().len(), event_count + 1);
    event_count += 1;

    let threshold = ManagementAction::SetThreshold(2);
    let threshold_signatures = vec![
        &env,
        signed(&client, &env, &one, &one_public, &threshold),
        signed(&client, &env, &two, &two_public, &threshold),
    ];
    client.manage(&threshold, &threshold_signatures);
    assert_eq!(env.events().all().events().len(), event_count + 1);
    event_count += 1;

    let policy = ManagementAction::SetPolicy(4, 12);
    let policy_signatures = vec![
        &env,
        signed(&client, &env, &one, &one_public, &policy),
        signed(&client, &env, &two, &two_public, &policy),
    ];
    client.manage(&policy, &policy_signatures);
    assert_eq!(env.events().all().events().len(), event_count + 1);
    event_count += 1;

    let invalid = ManagementAction::RemoveSigner(one_public.clone());
    let invalid_signature = signed(&client, &env, &one, &one_public, &invalid);
    assert!(client
        .try_manage(&invalid, &vec![&env, invalid_signature])
        .is_err());
    assert_eq!(env.events().all().events().len(), event_count);
}
