// Phase E4 — event emission tests (issue #9, threat-model T7).
//
// Definition of done (issue spec):
//  - Tests assert the exact events on each happy path.
//  - None are emitted on error paths (unauthorized, not funded,
//    invalid amount).
//
// Event shape (see ARCHITECTURE_ESSENTIALS.md § Events):
//  Topic:   ("ESCROW", action, escrow_id)
//           action ∈ { "created", "released", "refunded" }
//  Payload: the complete escrow state snapshot documented in
//           ARCHITECTURE_ESSENTIALS.md.
//
// condition_ref is opaque and is carried unchanged in the state snapshot.
//
// Note on env.events().all(): the Soroban test SDK clears the event
// buffer at the start of every top-level contract invocation. So
// env.events().all() returns only the events emitted by the *last*
// contract call made in a test, not a cumulative log. Each test
// therefore ends on the call whose events it wants to assert.

use docforum_escrow::{EscrowContract, EscrowContractClient, VestingSchedule, Withdrawn};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, IntoVal, String, Val, Vec,
};

// ── helpers ──────────────────────────────────────────────────────────────────

fn setup_token(env: &Env) -> (Address, TokenClient<'_>, StellarAssetClient<'_>) {
    let admin = Address::generate(env);
    let id = env.register_stellar_asset_contract_v2(admin).address();
    let token = TokenClient::new(env, &id);
    let asset = StellarAssetClient::new(env, &id);
    (id, token, asset)
}

fn state_payload(
    env: &Env,
    payer: &Address,
    payee: &Address,
    token: &Address,
    amount: i128,
    releasers: Vec<Address>,
    refund_after: Option<u64>,
    status: soroban_sdk::Symbol,
) -> Val {
    snapshot_v2(
        env,
        Snapshot {
            payer,
            payee,
            token,
            amount,
            condition_ref: "opaque-ref",
            releasers,
            threshold: 1,
            refund_after,
            refund_to: payer,
            release_not_before: None,
            status,
        },
    )
}

/// The fields a lifecycle test varies; the rest take their
/// `create_escrow` defaults (no acceptance gate, no callback, no fee, no
/// attester, no spender, one 10,000-bps share to `payee`).
struct Snapshot<'a> {
    payer: &'a Address,
    payee: &'a Address,
    token: &'a Address,
    amount: i128,
    condition_ref: &'a str,
    releasers: Vec<Address>,
    threshold: u32,
    refund_after: Option<u64>,
    refund_to: &'a Address,
    release_not_before: Option<u64>,
    status: soroban_sdk::Symbol,
}

/// Schema-2 `ESCROW` snapshot (docs/adr/0017): the version, then every
/// `EscrowData` field in its group.
fn snapshot_v2(env: &Env, s: Snapshot<'_>) -> Val {
    (
        docforum_escrow::EVENT_SCHEMA_VERSION,
        (
            s.payer.clone(),
            s.payee.clone(),
            s.token.clone(),
            s.amount,
            String::from_str(env, s.condition_ref),
            s.status,
        ),
        (s.releasers, s.threshold),
        (s.refund_after, s.refund_to.clone()),
        (s.release_not_before, false, Option::<u64>::None, false),
        // One 10,000-bps share to `payee` is implied, so published empty.
        Vec::<(Address, u32)>::new(env),
        (Option::<Address>::None, Option::<u32>::None),
        Option::<soroban_sdk::BytesN<32>>::None,
        Option::<Address>::None,
    )
        .into_val(env)
}

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    contract_id: Address,
    token_id: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
    escrow_id: u64,
}

/// Creates a funded escrow and returns the fixture. The event buffer after
/// this call contains exactly the "created" event — no further calls are
/// made, so the buffer is not cleared.
fn funded_escrow(env: &Env, amount: i128) -> Fixture<'_> {
    let (token_id, _token, asset) = setup_token(env);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    asset.mint(&payer, &1_000);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);

    let escrow_id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &amount,
        &String::from_str(env, "opaque-ref"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    Fixture {
        client,
        contract_id,
        token_id,
        payer,
        payee,
        releaser,
        escrow_id,
    }
}

fn funded_stream(env: &Env, amount: i128) -> Fixture<'_> {
    env.ledger().set_timestamp(100);
    env.mock_all_auths();

    let (token_id, _token, asset) = setup_token(env);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    asset.mint(&payer, &1_000);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);
    let escrow_id = client.create_streamed_escrow(
        &payer,
        &payee,
        &token_id,
        &amount,
        &String::from_str(env, "linear-stream"),
        &releaser,
        &None,
        &VestingSchedule {
            start: 100,
            end: 200,
            cliff: None,
        },
    );

    Fixture {
        client,
        contract_id,
        token_id,
        payer,
        payee,
        releaser,
        escrow_id,
    }
}

// ── create_escrow happy path ──────────────────────────────────────────────────

/// create_escrow must emit exactly one full-state event with topic
/// ("ESCROW", "created", escrow_id).
#[test]
fn create_emits_one_event_with_correct_topic_and_payload() {
    let env = Env::default();
    env.mock_all_auths();
    // funded_escrow ends on create_escrow — env.events().all() shows its events.
    let f = funded_escrow(&env, 300);

    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("created"),
                    f.escrow_id,
                )
                    .into_val(&env),
                state_payload(
                    &env,
                    &f.payer,
                    &f.payee,
                    &f.token_id,
                    300,
                    vec![&env, f.releaser.clone()],
                    None,
                    symbol_short!("Funded"),
                ),
            ),
        ]
    );
}

/// Error path: invalid amount emits no event.
#[test]
fn create_error_path_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, asset) = setup_token(&env);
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

    // Amount == 0 is rejected before any state change or event.
    let _ = client.try_create_escrow(
        &payer,
        &payee,
        &token_id,
        &0,
        &String::from_str(&env, "opaque-ref"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    // The failed try_create_escrow is the last call; its event buffer is empty.
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&contract_id)
            .events()
            .len(),
        0,
        "error path must not emit any events"
    );
}

// ── release happy path ────────────────────────────────────────────────────────

/// release must emit exactly one event with topic
/// ("ESCROW", "released", escrow_id) and payload (payer, payee, token, amount).
#[test]
fn release_emits_event_with_correct_topic_and_payload() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    // release is the last call — its events are what env.events().all() returns.
    f.client.release(&f.escrow_id, &f.releaser);

    // release emits exactly one "released" event (the create event was in the
    // prior invocation and is no longer in the buffer).
    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("released"),
                    f.escrow_id,
                )
                    .into_val(&env),
                state_payload(
                    &env,
                    &f.payer,
                    &f.payee,
                    &f.token_id,
                    300,
                    vec![&env, f.releaser.clone()],
                    None,
                    symbol_short!("Released"),
                ),
            ),
        ]
    );
}

/// A successful streamed withdrawal emits the exact amount paid and the
/// running withdrawn total, after the token transfer succeeds.
#[test]
fn golden_withdrawn_event() {
    let env = Env::default();
    let f = funded_stream(&env, 100);
    env.ledger().set_timestamp(150);

    assert_eq!(f.client.withdraw(&f.escrow_id, &f.payee), 50);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()[0],
        Withdrawn {
            escrow_id: f.escrow_id,
            payee: f.payee.clone(),
            amount: 50,
            withdrawn_total: 50,
        }
        .to_xdr(&env, &f.contract_id)
    );
}

/// Unauthorized and no-op withdrawals must not emit events.
#[test]
fn withdrawn_error_paths_emit_no_event() {
    let env = Env::default();
    let f = funded_stream(&env, 100);

    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &f.payee),
        Err(Ok(docforum_escrow::Error::NothingToWithdraw))
    );
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0
    );

    let intruder = Address::generate(&env);
    assert_eq!(
        f.client.try_withdraw(&f.escrow_id, &intruder),
        Err(Ok(docforum_escrow::Error::Unauthorized))
    );
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0
    );
}

/// Error path: release by an unauthorized caller emits no event.
#[test]
fn release_unauthorized_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);
    let stranger = Address::generate(&env);

    // The failed try_release is the last call; its events must be empty.
    let _ = f.client.try_release(&f.escrow_id, &stranger);

    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "unauthorized release must not emit any events"
    );
}

/// Error path: release on an already-released (non-funded) escrow emits no event.
#[test]
fn release_on_settled_escrow_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    // First release succeeds and emits "released".
    f.client.release(&f.escrow_id, &f.releaser);

    // Second release on the already-Released escrow must fail without emitting.
    let _ = f.client.try_release(&f.escrow_id, &f.releaser);

    // The failed second try_release is the last call — its buffer must be empty.
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "a failed second release must not emit any event"
    );
}

// ── refund happy path ─────────────────────────────────────────────────────────

/// refund must emit exactly one event with topic
/// ("ESCROW", "refunded", escrow_id) and payload
/// (payer, refund_to, token, amount).
/// refund_to == payer when no explicit destination was set.
#[test]
fn refund_emits_event_with_correct_topic_and_payload() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    // refund is the last call.
    f.client.refund(&f.escrow_id, &f.releaser);

    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("refunded"),
                    f.escrow_id,
                )
                    .into_val(&env),
                state_payload(
                    &env,
                    &f.payer,
                    &f.payee,
                    &f.token_id,
                    300,
                    vec![&env, f.releaser.clone()],
                    None,
                    symbol_short!("Refunded"),
                ),
            ),
        ]
    );
}

/// A sponsored refund keeps the full escrow state payload stable.
#[test]
fn refund_event_destination_is_refund_to_not_payer() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let refund_to = Address::generate(&env); // distinct from payer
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
        &400,
        &String::from_str(&env, "opaque-ref"),
        &releaser,
        &None,
        &false,
        &Some(refund_to.clone()),
        &None,
        &None,
    );

    // refund is the last call — its events are captured.
    client.refund(&escrow_id, &releaser);

    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        vec![
            &env,
            (
                contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("refunded"),
                    escrow_id
                )
                    .into_val(&env),
                snapshot_v2(
                    &env,
                    Snapshot {
                        payer: &payer,
                        payee: &payee,
                        token: &token_id,
                        amount: 400,
                        condition_ref: "opaque-ref",
                        releasers: vec![&env, releaser.clone()],
                        threshold: 1,
                        refund_after: None,
                        // The point of this test: the snapshot names the
                        // sponsor's refund destination, not the payer.
                        refund_to: &refund_to,
                        release_not_before: None,
                        status: symbol_short!("Refunded"),
                    },
                ),
            ),
        ]
    );
}

/// Error path: refund by an unauthorized caller emits no event.
#[test]
fn refund_unauthorized_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);
    let stranger = Address::generate(&env);

    // The failed try_refund is the last call; its buffer must be empty.
    let _ = f.client.try_refund(&f.escrow_id, &stranger);

    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "unauthorized refund must not emit any events"
    );
}

/// Error path: refund on an already-settled escrow emits no event.
#[test]
fn refund_on_settled_escrow_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    // First refund succeeds.
    f.client.refund(&f.escrow_id, &f.releaser);

    // Second refund on the already-Refunded escrow must fail without emitting.
    let _ = f.client.try_refund(&f.escrow_id, &f.releaser);

    // The failed second try_refund is the last call — its buffer must be empty.
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "a failed second refund must not emit any event"
    );
}

/// Error path: release on an unknown escrow id emits no event.
#[test]
fn release_unknown_escrow_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    let _ = f.client.try_release(&999_999, &f.releaser);

    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "release on unknown escrow id must not emit any events"
    );
}

/// Error path: refund on an unknown escrow id emits no event.
#[test]
fn refund_unknown_escrow_emits_no_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    let _ = f.client.try_refund(&999_999, &f.releaser);

    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&f.contract_id)
            .events()
            .len(),
        0,
        "refund on unknown escrow id must not emit any events"
    );
}

/// Happy path: timeout refund after deadline emits a "refunded" event.
#[test]
fn timeout_refund_after_deadline_emits_refunded_event() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let (token_id, _token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let stranger = Address::generate(&env);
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

    let deadline = 1_100u64;
    let escrow_id = client.create_escrow(
        &payer,
        &payee,
        &token_id,
        &500,
        &String::from_str(&env, "opaque-ref"),
        &releaser,
        &Some(deadline),
        &false,
        &None,
        &None,
        &None,
    );

    // Advance past deadline — stranger is authorized to trigger timeout refund.
    env.ledger().set_timestamp(deadline + 1);
    client.refund(&escrow_id, &stranger);

    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        vec![
            &env,
            (
                contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("refunded"),
                    escrow_id
                )
                    .into_val(&env),
                state_payload(
                    &env,
                    &payer,
                    &payee,
                    &token_id,
                    500,
                    vec![&env, releaser.clone()],
                    Some(deadline),
                    symbol_short!("Refunded"),
                ),
            ),
        ]
    );
}

/// Happy path: release_with_approvals on an M-of-N escrow emits "released" event.
#[test]
fn release_with_approvals_emits_released_event() {
    let env = Env::default();
    env.mock_all_auths();

    let (token_id, _token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let r1 = Address::generate(&env);
    let r2 = Address::generate(&env);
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

    let mut releasers = Vec::new(&env);
    releasers.push_back(r1.clone());
    releasers.push_back(r2.clone());

    let escrow_id = client.create_escrow_with_releasers(
        &payer,
        &payee,
        &token_id,
        &350,
        &String::from_str(&env, "quorum-ref"),
        &releasers,
        &2, // threshold = 2 of 2
        &None,
        &false,
        &None,
    );

    let mut approvers = Vec::new(&env);
    approvers.push_back(r1.clone());
    approvers.push_back(r2.clone());

    client.release_with_approvals(&escrow_id, &approvers);

    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        vec![
            &env,
            (
                contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("released"),
                    escrow_id
                )
                    .into_val(&env),
                snapshot_v2(
                    &env,
                    Snapshot {
                        payer: &payer,
                        payee: &payee,
                        token: &token_id,
                        amount: 350,
                        condition_ref: "quorum-ref",
                        releasers,
                        threshold: 2,
                        refund_after: None,
                        refund_to: &payer,
                        release_not_before: None,
                        status: symbol_short!("Released"),
                    },
                ),
            ),
        ]
    );
}

// ── golden tests: non-lifecycle events (issue #312) ─────────────────────────
//
// One test per non-lifecycle event. Each ends on the emitting call and
// asserts the exact topics and payload, so any change to these shapes is a
// deliberate, reviewed diff. Consumers:
//  - `accepted`, `top_up`, `rotate`, `pay_xfer`, `contrib`, `claimed`:
//    the indexer's partial-event handler (`indexer/src/mappings/index.ts`,
//    `PARTIAL_TOPICS` in `indexer/project.ts`). The SDK's `getEvents`
//    decoder (`sdk/src/events.ts`) currently surfaces them as `unknown`.
//  - `payee_refunded`, `paused`, `unpaused` (`#[contractevent]` structs in
//    `src/types.rs`): no indexer mapping yet; the SDK's `getEvents`
//    decoder (`sdk/src/events.ts`) surfaces them as `unknown`.

use docforum_escrow::{Paused, PayeeRefunded, Unpaused};
use soroban_sdk::Event as _;

/// Golden: `accept` emits ("accepted", escrow_id) => (payee, accepted_at).
/// Consumed by the indexer's `accepted` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_accepted_event() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_234);
    let (token_id, _token, asset) = setup_token(&env);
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
    let escrow_id = client.create_escrow_with_acceptance(
        &payer,
        &payee,
        &token_id,
        &300,
        &String::from_str(&env, "opaque-ref"),
        &releaser,
        &None,
        &true,
        &None,
    );

    client.accept(&escrow_id, &payee);

    assert_eq!(
        env.events().all().filter_by_contract(&contract_id),
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("accepted"), escrow_id).into_val(&env),
                (payee.clone(), 1_234u64).into_val(&env),
            ),
        ]
    );
}

/// Golden: `top_up` emits ("top_up", escrow_id) => (amount, new_total).
/// Consumed by the indexer's `top_up` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_top_up_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    f.client.top_up(&f.escrow_id, &f.payer, &200);

    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (symbol_short!("top_up"), f.escrow_id).into_val(&env),
                (200i128, 500i128).into_val(&env),
            ),
        ]
    );
}

/// Golden: `rotate_releaser` emits ("rotate", escrow_id) => (old, new).
/// Consumed by the indexer's `rotate` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_rotate_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);
    let new_releaser = Address::generate(&env);

    f.client
        .rotate_releaser(&f.escrow_id, &f.releaser, &new_releaser);

    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (symbol_short!("rotate"), f.escrow_id).into_val(&env),
                (f.releaser.clone(), new_releaser.clone()).into_val(&env),
            ),
        ]
    );
}

/// Golden: `transfer_payee` emits ("pay_xfer", escrow_id) => (old, new).
/// Consumed by the indexer's `pay_xfer` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_pay_xfer_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);
    let new_payee = Address::generate(&env);

    f.client.transfer_payee(&f.escrow_id, &f.payee, &new_payee);

    assert_eq!(
        env.events().all().filter_by_contract(&f.contract_id),
        vec![
            &env,
            (
                f.contract_id.clone(),
                (symbol_short!("pay_xfer"), f.escrow_id).into_val(&env),
                (f.payee.clone(), new_payee.clone()).into_val(&env),
            ),
        ]
    );
}

struct PooledFixture<'a> {
    client: EscrowContractClient<'a>,
    contract_id: Address,
    asset: StellarAssetClient<'a>,
    escrow_id: u64,
}

const POOL_DEADLINE: u64 = 1_500;

fn pooled_escrow(env: &Env, target: i128) -> PooledFixture<'_> {
    env.ledger().set_timestamp(1_000);
    let (token_id, _token, asset) = setup_token(env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);
    let escrow_id = client.create_pooled_escrow(
        &Address::generate(env),
        &Address::generate(env),
        &token_id,
        &target,
        &String::from_str(env, "opaque-ref"),
        &Address::generate(env),
        &POOL_DEADLINE,
    );
    PooledFixture {
        client,
        contract_id,
        asset,
        escrow_id,
    }
}

/// Golden: `contribute` emits ("contrib", escrow_id) =>
/// (contributor, amount, pooled_total).
/// Consumed by the indexer's `contrib` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_contrib_event() {
    let env = Env::default();
    env.mock_all_auths();
    let p = pooled_escrow(&env, 100);
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    p.asset.mint(&a, &30);
    p.asset.mint(&b, &25);
    p.client.contribute(&p.escrow_id, &a, &30);

    p.client.contribute(&p.escrow_id, &b, &25);

    assert_eq!(
        env.events().all().filter_by_contract(&p.contract_id),
        vec![
            &env,
            (
                p.contract_id.clone(),
                (symbol_short!("contrib"), p.escrow_id).into_val(&env),
                (b.clone(), 25i128, 55i128).into_val(&env),
            ),
        ]
    );
}

/// Golden: `claim_refund` emits ("claimed", escrow_id) =>
/// (contributor, refund_amount). Two contributors, so this first claim does
/// not close the round and emits only `claimed` (the closing claim also
/// emits the lifecycle `refunded` snapshot).
/// Consumed by the indexer's `claimed` case in `indexer/src/mappings/index.ts`.
#[test]
fn golden_claimed_event() {
    let env = Env::default();
    env.mock_all_auths();
    let p = pooled_escrow(&env, 100);
    let a = Address::generate(&env);
    let b = Address::generate(&env);
    p.asset.mint(&a, &30);
    p.asset.mint(&b, &25);
    p.client.contribute(&p.escrow_id, &a, &30);
    p.client.contribute(&p.escrow_id, &b, &25);
    env.ledger().set_timestamp(POOL_DEADLINE + 1);

    p.client.claim_refund(&p.escrow_id, &a);

    assert_eq!(
        env.events().all().filter_by_contract(&p.contract_id),
        vec![
            &env,
            (
                p.contract_id.clone(),
                (symbol_short!("claimed"), p.escrow_id).into_val(&env),
                (a.clone(), 30i128).into_val(&env),
            ),
        ]
    );
}

/// Golden: a payee-initiated `refund` emits the lifecycle ("ESCROW",
/// "refunded", id) snapshot followed by `PayeeRefunded` (topics:
/// "payee_refunded", escrow_id, payer, payee; data: {amount}).
/// No indexer mapping yet; `sdk/src/events.ts` surfaces it as `unknown`.
#[test]
fn golden_payee_refunded_event() {
    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);

    f.client.refund(&f.escrow_id, &f.payee);

    let emitted = env.events().all().filter_by_contract(&f.contract_id);
    let events = emitted.events();
    assert_eq!(events.len(), 2);
    assert_eq!(
        events[1],
        PayeeRefunded {
            escrow_id: f.escrow_id,
            payer: f.payer.clone(),
            payee: f.payee.clone(),
            amount: 300,
        }
        .to_xdr(&env, &f.contract_id)
    );
    // Pin the struct-encoded shape too, so a change to the
    // `#[contractevent]` declaration (name, topic order, data format) fails
    // here rather than only in the struct round-trip above.
    assert_eq!(
        emitted,
        vec![
            &env,
            (
                f.contract_id.clone(),
                (
                    symbol_short!("ESCROW"),
                    symbol_short!("refunded"),
                    f.escrow_id
                )
                    .into_val(&env),
                state_payload(
                    &env,
                    &f.payer,
                    &f.payee,
                    &f.token_id,
                    300,
                    vec![&env, f.releaser.clone()],
                    None,
                    symbol_short!("Refunded"),
                ),
            ),
            (
                f.contract_id.clone(),
                (
                    soroban_sdk::Symbol::new(&env, "payee_refunded"),
                    f.escrow_id,
                    f.payer.clone(),
                    f.payee.clone(),
                )
                    .into_val(&env),
                soroban_sdk::map![&env, (symbol_short!("amount"), 300i128)].into_val(&env),
            ),
        ]
    );
}

/// Golden: `pause` emits `Paused` (topics: "paused", admin; data: {}).
/// No indexer mapping yet; `sdk/src/events.ts` surfaces it as `unknown`.
#[test]
fn golden_paused_event() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    client.pause(&admin);

    let emitted = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(
        emitted.events(),
        &[Paused {
            admin: admin.clone()
        }
        .to_xdr(&env, &contract_id)]
    );
    assert_eq!(
        emitted,
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("paused"), admin.clone()).into_val(&env),
                soroban_sdk::Map::<soroban_sdk::Symbol, Val>::new(&env).into_val(&env),
            ),
        ]
    );
}

/// Golden: `unpause` emits `Unpaused` (topics: "unpaused", admin; data: {}).
/// No indexer mapping yet; `sdk/src/events.ts` surfaces it as `unknown`.
#[test]
fn golden_unpaused_event() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);
    client.pause(&admin);

    client.unpause(&admin);

    let emitted = env.events().all().filter_by_contract(&contract_id);
    assert_eq!(
        emitted.events(),
        &[Unpaused {
            admin: admin.clone()
        }
        .to_xdr(&env, &contract_id)]
    );
    assert_eq!(
        emitted,
        vec![
            &env,
            (
                contract_id.clone(),
                (symbol_short!("unpaused"), admin.clone()).into_val(&env),
                soroban_sdk::Map::<soroban_sdk::Symbol, Val>::new(&env).into_val(&env),
            ),
        ]
    );
}

// ── schema-2 snapshot completeness (issue #291, docs/adr/0017) ──────────────

/// The topics and data of the one event `contract` emitted in the last call.
fn only_event(env: &Env, contract: &Address) -> (Vec<Val>, Val) {
    use soroban_sdk::{xdr, TryFromVal};
    let emitted = env.events().all().filter_by_contract(contract);
    let events = emitted.events();
    assert_eq!(events.len(), 1);
    let xdr::ContractEventBody::V0(body) = &events[0].body;
    let mut topics = Vec::new(env);
    for topic in body.topics.iter().as_slice() {
        topics.push_back(Val::try_from_val(env, topic).unwrap());
    }
    (topics, Val::try_from_val(env, &body.data).unwrap())
}

/// The decoded schema-2 `ESCROW` payload, group by group.
type SnapshotV2 = (
    u32,
    (Address, Address, Address, i128, String, soroban_sdk::Symbol),
    (Vec<Address>, u32),
    (Option<u64>, Address),
    (Option<u64>, bool, Option<u64>, bool),
    Vec<(Address, u32)>,
    (Option<Address>, Option<u32>),
    Option<soroban_sdk::BytesN<32>>,
    Option<Address>,
);

/// Every `EscrowData` field can be recovered from the `created` event alone,
/// and matches `get_escrow`. Uses the fields schema 1 dropped — a sponsor's
/// `refund_to` distinct from the payer and a `release_not_before` — plus a
/// refund deadline and a protocol fee, so no slot is left at its default.
#[test]
fn created_snapshot_carries_every_escrow_data_field() {
    use docforum_escrow::EscrowStatus;
    use soroban_sdk::TryFromVal;

    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let (token_id, _token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    let sponsor_refund_to = Address::generate(&env);
    let fee_recipient = Address::generate(&env);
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

    let escrow_id = client.create_escrow_release_time(
        &payer,
        &payee,
        &token_id,
        &600,
        &String::from_str(&env, "opaque-ref"),
        &releaser,
        &Some(5_000),
        &false,
        &Some(sponsor_refund_to.clone()),
        &Some(2_000),
        &Some(fee_recipient.clone()),
        &Some(250),
    );

    let (topics, data) = only_event(&env, &contract_id);
    assert_eq!(
        topics,
        soroban_sdk::vec![
            &env,
            symbol_short!("ESCROW").into_val(&env),
            symbol_short!("created").into_val(&env),
            escrow_id.into_val(&env),
        ]
    );
    let snap = SnapshotV2::try_from_val(&env, &data).expect("schema-2 layout");
    let stored = client.get_escrow(&escrow_id);

    let (version, parties, auth, refund, release, payees, fee, attester, spender) = snap;
    assert_eq!(version, docforum_escrow::EVENT_SCHEMA_VERSION);
    assert_eq!(version, 2);
    let (s_payer, s_payee, s_token, s_amount, s_ref, s_status) = parties;
    assert_eq!(s_payer, stored.payer);
    assert_eq!(s_payee, stored.payee);
    assert_eq!(s_token, stored.token);
    assert_eq!(s_amount, stored.amount);
    assert_eq!(s_ref, stored.condition_ref);
    assert_eq!(stored.status, EscrowStatus::Funded);
    assert_eq!(s_status, symbol_short!("Funded"));
    assert_eq!(auth, (stored.releasers.clone(), stored.threshold));
    assert_eq!(refund, (stored.refund_after, stored.refund_to.clone()));
    assert_eq!(refund.1, sponsor_refund_to);
    assert_eq!(
        release,
        (
            stored.release_not_before,
            stored.requires_acceptance,
            stored.accepted_at,
            stored.notify_payee,
        )
    );
    assert_eq!(release.0, Some(2_000));
    // The ordinary single full share is published empty and expands to
    // `[(payee, 10_000)]`.
    assert!(payees.is_empty());
    assert_eq!(stored.payees.len(), 1);
    let share = stored.payees.get_unchecked(0);
    assert_eq!((share.payee, share.basis_points), (s_payee.clone(), 10_000));
    assert_eq!(fee, (stored.fee_recipient.clone(), stored.fee_bps));
    assert_eq!(fee, (Some(fee_recipient), Some(250)));
    assert_eq!(attester, stored.attester);
    assert_eq!(spender, stored.spender);
    assert_eq!(spender, None);
}

/// A schema-1 decoder (the flat 13-value tuple led by the payer's address)
/// must not mis-read a schema-2 payload: it has 9 values, not 12 or 13, and
/// slot 0 is the `u32` version where schema 1 had the payer's address.
#[test]
fn schema_2_payload_is_distinguishable_from_schema_1() {
    use soroban_sdk::TryFromVal;

    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 300);
    let (_, data) = only_event(&env, &f.contract_id);

    let values = Vec::<Val>::try_from_val(&env, &data).unwrap();
    assert_eq!(values.len(), 9);
    assert_ne!(values.len(), 12);
    assert_ne!(values.len(), 13);
    let slot0 = values.get_unchecked(0);
    assert!(Address::try_from_val(&env, &slot0).is_err());
    assert_eq!(
        u32::try_from_val(&env, &slot0).unwrap(),
        docforum_escrow::EVENT_SCHEMA_VERSION
    );
}

/// A split escrow publishes every share, in order, so the payout routing is
/// recoverable from the event alone.
#[test]
fn split_snapshot_publishes_every_payee_share() {
    use docforum_escrow::PayeeShare;
    use soroban_sdk::TryFromVal;

    let env = Env::default();
    env.mock_all_auths();
    let (token_id, _token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let releaser = Address::generate(&env);
    let first = Address::generate(&env);
    let second = Address::generate(&env);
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
    let shares = vec![
        &env,
        PayeeShare {
            payee: first.clone(),
            basis_points: 6_000,
        },
        PayeeShare {
            payee: second.clone(),
            basis_points: 4_000,
        },
    ];

    client.create_split_escrow(
        &payer,
        &shares,
        &token_id,
        &100,
        &String::from_str(&env, "split-ref"),
        &releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );

    let (_, data) = only_event(&env, &contract_id);
    let snap = SnapshotV2::try_from_val(&env, &data).expect("schema-2 layout");
    assert_eq!(snap.1 .1, first);
    assert_eq!(
        snap.5,
        vec![&env, (first.clone(), 6_000u32), (second.clone(), 4_000u32)]
    );
}

/// An allowance-funded escrow publishes its `spender` (issue #116), so the
/// third party that moved the funds is recoverable from the event alone.
#[test]
fn allowance_snapshot_publishes_the_spender() {
    use soroban_sdk::TryFromVal;

    let env = Env::default();
    env.mock_all_auths();
    let (token_id, token, asset) = setup_token(&env);
    let payer = Address::generate(&env);
    let spender = Address::generate(&env);
    asset.mint(&payer, &1_000);
    token.approve(&payer, &spender, &500, &200);
    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract_id);

    let escrow_id = client.create_escrow_from(
        &spender,
        &payer,
        &Address::generate(&env),
        &token_id,
        &300,
        &String::from_str(&env, "allowance-ref"),
        &Address::generate(&env),
        &None,
        &false,
        &None,
        &None,
    );

    let (_, data) = only_event(&env, &contract_id);
    let snap = SnapshotV2::try_from_val(&env, &data).expect("schema-2 layout");
    assert_eq!(snap.8, Some(spender));
    assert_eq!(snap.8, client.get_escrow(&escrow_id).spender);
    assert_eq!(snap.1 .0, payer);
}

/// After `transfer_payee` the single stored share still names the original
/// payee, so the snapshot must list it instead of publishing the empty list,
/// which decoders expand to `[(payee, 10_000)]` (docs/adr/0017).
///
/// Kills internal.rs `publish_state`: both `&&` -> `||`.
#[test]
fn snapshot_after_transfer_payee_lists_the_unchanged_share() {
    use soroban_sdk::TryFromVal;

    let env = Env::default();
    env.mock_all_auths();
    let f = funded_escrow(&env, 500);
    let new_payee = Address::generate(&env);
    f.client.transfer_payee(&f.escrow_id, &f.payee, &new_payee);
    f.client.release(&f.escrow_id, &f.releaser);

    let (_topics, data) = only_event(&env, &f.contract_id);
    let snap = SnapshotV2::try_from_val(&env, &data).expect("schema-2 layout");
    assert_eq!(snap.1 .1, new_payee);
    assert_eq!(snap.5, vec![&env, (f.payee.clone(), 10_000)]);
}
