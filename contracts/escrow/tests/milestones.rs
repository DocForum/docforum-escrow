use docforum_escrow::{
    Error, EscrowContract, EscrowContractClient, EscrowStatus, MilestoneTranche, MAX_MILESTONES,
};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Vec,
};

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    token: TokenClient<'a>,
    token_id: Address,
    contract_id: Address,
    pause_admin: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
}

fn setup(env: &Env, payer_balance: i128) -> Fixture<'_> {
    env.ledger().set_timestamp(1_000);
    env.mock_all_auths();

    let admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(admin).address();
    let token = TokenClient::new(env, &token_id);
    let asset = StellarAssetClient::new(env, &token_id);
    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let releaser = Address::generate(env);
    let pause_admin = Address::generate(env);
    asset.mint(&payer, &payer_balance);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            pause_admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);

    Fixture {
        client,
        token,
        token_id,
        contract_id,
        pause_admin,
        payer,
        payee,
        releaser,
    }
}

fn vec_i128(env: &Env, values: &[i128]) -> Vec<i128> {
    let mut out = Vec::new(env);
    for &v in values {
        out.push_back(v);
    }
    out
}

#[test]
fn in_order_milestone_releases_update_status_remainder_and_solvency() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let schedule = vec_i128(&env, &[200, 300, 500]);

    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-in-order"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &schedule,
    );

    assert_eq!(f.client.get_status(&id), EscrowStatus::Funded);
    assert_eq!(f.client.get_escrow(&id).amount, 1_000);
    assert_eq!(f.client.solvency(&f.token_id), (1_000, 1_000));
    let tranches = f.client.get_milestones(&id);
    assert_eq!(tranches.len(), 3);
    assert_eq!(
        tranches.get(0),
        Some(MilestoneTranche {
            amount: 200,
            released: false
        })
    );

    // Release tranche 0 -> PartiallyReleased
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);
    assert_eq!(f.client.get_escrow(&id).amount, 800);
    assert_eq!(f.token.balance(&f.payee), 200);
    assert_eq!(f.client.solvency(&f.token_id), (800, 800));
    assert!(f.client.get_milestones(&id).get(0).unwrap().released);
    assert!(!f.client.get_milestones(&id).get(1).unwrap().released);

    // Release tranche 1 -> still PartiallyReleased
    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);
    assert_eq!(f.client.get_escrow(&id).amount, 500);
    assert_eq!(f.token.balance(&f.payee), 500);
    assert_eq!(f.client.solvency(&f.token_id), (500, 500));

    // Release final tranche 2 -> terminal Released, record reclaimed
    f.client.release_milestone(&id, &2, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
    assert!(matches!(
        f.client.try_get_escrow(&id),
        Err(Ok(Error::NotFound))
    ));
    assert_eq!(f.token.balance(&f.payee), 1_000);
    assert_eq!(f.token.balance(&f.contract_id), 0);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));

    // Milestones remain readable post-settlement
    let settled_tranches = f.client.get_milestones(&id);
    for idx in 0..3 {
        assert!(settled_tranches.get(idx).unwrap().released);
    }

    // Any further release or refund fails with NotFunded
    assert_eq!(
        f.client.try_release_milestone(&id, &0, &f.releaser),
        Err(Ok(Error::NotFunded))
    );
    assert_eq!(
        f.client.try_refund(&id, &f.releaser),
        Err(Ok(Error::NotFunded))
    );
}

#[test]
fn out_of_order_milestone_releases_work_and_settle_cleanly() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let schedule = vec_i128(&env, &[100, 250, 400, 250]);

    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-ooo"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &schedule,
    );

    // Release in order: 2, 0, 3, 1
    f.client.release_milestone(&id, &2, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);
    assert_eq!(f.token.balance(&f.payee), 400);
    assert_eq!(f.client.get_escrow(&id).amount, 600);

    // Releasing index 2 again fails
    assert_eq!(
        f.client.try_release_milestone(&id, &2, &f.releaser),
        Err(Ok(Error::MilestoneAlreadyReleased))
    );

    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 500);
    assert_eq!(f.client.get_escrow(&id).amount, 500);

    f.client.release_milestone(&id, &3, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 750);
    assert_eq!(f.client.get_escrow(&id).amount, 250);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);

    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 1_000);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));
}

#[test]
fn sum_paid_invariant_holds_across_every_tranche_release_and_refund_interleaving() {
    // Test every possible sequence of 0, 1, or 2 releases on a 3-tranche
    // escrow followed by a refund: payee + payer must always equal total,
    // and refund must return only the unreleased remainder.
    let amounts = [170_i128, 290_i128, 540_i128];
    let total = 1_000_i128;
    let sequences: &[&[u32]] = &[
        &[],
        &[0],
        &[1],
        &[2],
        &[0, 1],
        &[1, 0],
        &[0, 2],
        &[2, 0],
        &[1, 2],
        &[2, 1],
    ];

    for seq in sequences {
        let env = Env::default();
        let f = setup(&env, total);
        let schedule = vec_i128(&env, &amounts);
        let id = f.client.create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &total,
            &String::from_str(&env, "ms-interleave"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &schedule,
        );

        let mut expected_released = 0_i128;
        for &idx in *seq {
            f.client.release_milestone(&id, &idx, &f.releaser);
            expected_released += amounts[idx as usize];
            assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);
            assert_eq!(f.token.balance(&f.payee), expected_released);
            assert_eq!(
                f.client.solvency(&f.token_id),
                (total - expected_released, total - expected_released)
            );
        }

        // Refund returns only the unreleased remainder
        f.client.refund(&id, &f.releaser);
        let expected_refunded = total - expected_released;
        assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
        assert_eq!(f.token.balance(&f.payee), expected_released);
        assert_eq!(f.token.balance(&f.payer), expected_refunded);
        assert_eq!(f.token.balance(&f.payee) + f.token.balance(&f.payer), total);
        assert_eq!(f.client.solvency(&f.token_id), (0, 0));
        assert!(matches!(
            f.client.try_get_escrow(&id),
            Err(Ok(Error::NotFound))
        ));

        // Milestones record accurately preserves which tranches were released
        let final_tranches = f.client.get_milestones(&id);
        for idx in 0..3u32 {
            let was_released = seq.contains(&idx);
            assert_eq!(final_tranches.get(idx).unwrap().released, was_released);
        }

        // No further releases or refunds possible
        for idx in 0..3u32 {
            assert_eq!(
                f.client.try_release_milestone(&id, &idx, &f.releaser),
                Err(Ok(Error::NotFunded))
            );
        }
        assert_eq!(
            f.client.try_refund(&id, &f.releaser),
            Err(Ok(Error::NotFunded))
        );
    }
}

#[test]
fn timeout_refund_applies_to_unreleased_remainder_only() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let sponsor_refund_to = Address::generate(&env);
    let stranger = Address::generate(&env);
    let deadline = 2_000_u64;

    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-timeout"),
        &f.releaser,
        &Some(deadline),
        &false,
        &Some(sponsor_refund_to.clone()),
        &None,
        &None,
        &vec_i128(&env, &[350, 650]),
    );

    // Release first tranche
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);
    assert_eq!(f.token.balance(&f.payee), 350);

    // Before deadline, stranger cannot refund
    env.ledger().set_timestamp(deadline - 1);
    assert_eq!(
        f.client.try_refund(&id, &stranger),
        Err(Ok(Error::Unauthorized))
    );

    // At deadline, stranger can refund only the 650 remainder to refund_to
    env.ledger().set_timestamp(deadline);
    f.client.refund(&id, &stranger);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
    assert_eq!(f.token.balance(&f.payee), 350);
    assert_eq!(f.token.balance(&sponsor_refund_to), 650);
    assert_eq!(f.token.balance(&f.payer), 0);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));
}

#[test]
fn payee_voluntary_refund_on_partially_released_returns_remainder() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-payee-refund"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[400, 600]),
    );

    f.client.release_milestone(&id, &0, &f.releaser);
    f.client.refund(&id, &f.payee);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
    assert_eq!(f.token.balance(&f.payee), 400);
    assert_eq!(f.token.balance(&f.payer), 600);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));
}

#[test]
fn single_tranche_milestone_and_plain_escrow_compatibility() {
    let env = Env::default();
    let f = setup(&env, 2_000);

    // Single-tranche milestone escrow transitions directly Funded -> Released
    let ms_id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &500,
        &String::from_str(&env, "ms-single"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[500]),
    );
    f.client.release_milestone(&ms_id, &0, &f.releaser);
    assert_eq!(f.client.get_status(&ms_id), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.payee), 500);

    // Plain single-tranche escrow rejects milestone calls with NotMilestone
    let plain_id = f.client.create_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &500,
        &String::from_str(&env, "plain"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
    );
    assert_eq!(
        f.client.try_get_milestones(&plain_id),
        Err(Ok(Error::NotMilestone))
    );
    assert_eq!(
        f.client.try_release_milestone(&plain_id, &0, &f.releaser),
        Err(Ok(Error::NotMilestone))
    );
    f.client.release(&plain_id, &f.releaser);
    assert_eq!(f.client.get_status(&plain_id), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.payee), 1_000);
}

#[test]
fn full_release_on_partially_released_milestone_closes_all_remaining_tranches() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-early-close"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[200, 300, 500]),
    );

    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 200);

    // Full release pays remaining 800 and marks all tranches released
    f.client.release(&id, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
    assert_eq!(f.token.balance(&f.payee), 1_000);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));
    let tranches = f.client.get_milestones(&id);
    for idx in 0..3 {
        assert!(tranches.get(idx).unwrap().released);
    }
}

#[test]
fn schedule_validation_rejects_invalid_inputs_and_accepts_max_tranches() {
    let env = Env::default();
    let f = setup(&env, 10_000);

    // Empty schedule
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &String::from_str(&env, "empty"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[]),
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );

    // Zero or negative tranche
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &String::from_str(&env, "zero"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[100, 0]),
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &String::from_str(&env, "neg"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[150, -50]),
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );

    // Sum mismatch
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &String::from_str(&env, "mismatch"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[40, 50]),
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );

    // Overflowing sum
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &100,
            &String::from_str(&env, "overflow"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[i128::MAX, 1]),
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );

    // Exceeds MAX_MILESTONES (17 tranches)
    let mut too_many = Vec::new(&env);
    for _ in 0..=MAX_MILESTONES {
        too_many.push_back(10_i128);
    }
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &(i128::from(MAX_MILESTONES + 1) * 10),
            &String::from_str(&env, "too-many"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &too_many,
        ),
        Err(Ok(Error::InvalidMilestoneSchedule))
    );

    // Exactly MAX_MILESTONES succeeds
    let mut max_schedule = Vec::new(&env);
    for _ in 0..MAX_MILESTONES {
        max_schedule.push_back(10_i128);
    }
    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &(i128::from(MAX_MILESTONES) * 10),
        &String::from_str(&env, "max-ok"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &max_schedule,
    );
    assert_eq!(f.client.get_milestones(&id).len(), MAX_MILESTONES);
}

#[test]
fn authorization_index_bounds_and_unknown_ids() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let stranger = Address::generate(&env);

    assert_eq!(f.client.try_get_milestones(&999), Err(Ok(Error::NotFound)));
    assert_eq!(
        f.client.try_release_milestone(&999, &0, &f.releaser),
        Err(Ok(Error::NotFound))
    );

    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-auth"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[400, 600]),
    );

    // Non-releasers rejected
    for bad in [&f.payer, &f.payee, &stranger] {
        assert_eq!(
            f.client.try_release_milestone(&id, &0, bad),
            Err(Ok(Error::Unauthorized))
        );
    }

    // Out-of-bounds index rejected
    assert_eq!(
        f.client.try_release_milestone(&id, &2, &f.releaser),
        Err(Ok(Error::InvalidMilestoneIndex))
    );
    assert_eq!(
        f.client.try_release_milestone(&id, &u32::MAX, &f.releaser),
        Err(Ok(Error::InvalidMilestoneIndex))
    );
}

#[test]
fn protocol_fee_applies_per_released_tranche_and_never_on_refund() {
    let env = Env::default();
    let f = setup(&env, 1_000);
    let fee_recipient = Address::generate(&env);

    // 5% fee (500 bps)
    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-fee"),
        &f.releaser,
        &None,
        &false,
        &None,
        &Some(fee_recipient.clone()),
        &Some(500),
        &vec_i128(&env, &[200, 300, 500]),
    );

    // Tranche 0 (200): fee = 10, payee = 190
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&fee_recipient), 10);
    assert_eq!(f.token.balance(&f.payee), 190);
    assert_eq!(f.client.solvency(&f.token_id), (800, 800));

    // Tranche 1 (300): fee = 15, payee = 285
    f.client.release_milestone(&id, &1, &f.releaser);
    assert_eq!(f.token.balance(&fee_recipient), 25);
    assert_eq!(f.token.balance(&f.payee), 475);
    assert_eq!(f.client.solvency(&f.token_id), (500, 500));

    // Refund remaining tranche 2 (500): NO fee, full 500 back to payer
    f.client.refund(&id, &f.releaser);
    assert_eq!(f.token.balance(&fee_recipient), 25);
    assert_eq!(f.token.balance(&f.payee), 475);
    assert_eq!(f.token.balance(&f.payer), 500);
    assert_eq!(f.client.solvency(&f.token_id), (0, 0));
}

#[test]
fn emergency_pause_blocks_creation_but_never_release_milestone_or_refund() {
    let env = Env::default();
    let f = setup(&env, 2_000);
    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-pause"),
        &f.releaser,
        &None,
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[400, 600]),
    );

    f.client.pause(&f.pause_admin);

    // New milestone escrow blocked while paused
    assert_eq!(
        f.client.try_create_milestone_escrow(
            &f.payer,
            &f.payee,
            &f.token_id,
            &500,
            &String::from_str(&env, "ms-blocked"),
            &f.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
            &vec_i128(&env, &[500]),
        ),
        Err(Ok(Error::Paused))
    );

    // Existing milestone escrow can still release and refund while paused
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.token.balance(&f.payee), 400);
    f.client.refund(&id, &f.releaser);
    assert_eq!(f.token.balance(&f.payer), 1_600);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Refunded);
}

#[test]
fn top_up_and_settle_rejected_while_rotation_and_payee_transfer_work_partially_released() {
    let env = Env::default();
    let f = setup(&env, 2_000);
    let new_payee = Address::generate(&env);
    let new_releaser = Address::generate(&env);

    let id = f.client.create_milestone_escrow(
        &f.payer,
        &f.payee,
        &f.token_id,
        &1_000,
        &String::from_str(&env, "ms-ops"),
        &f.releaser,
        &Some(2_000),
        &false,
        &None,
        &None,
        &None,
        &vec_i128(&env, &[400, 600]),
    );

    // top_up and settle rejected
    assert_eq!(
        f.client.try_top_up(&id, &f.payer, &100),
        Err(Ok(Error::MilestoneTopUpUnsupported))
    );
    assert_eq!(
        f.client.try_settle(&id, &f.releaser, &500),
        Err(Ok(Error::SettlementNotSupported))
    );

    // Release tranche 0 -> PartiallyReleased
    f.client.release_milestone(&id, &0, &f.releaser);
    assert_eq!(f.client.get_status(&id), EscrowStatus::PartiallyReleased);

    // Payee transfer, releaser rotation, and deadline extension still work
    f.client.transfer_payee(&id, &f.payee, &new_payee);
    f.client.rotate_releaser(&id, &f.releaser, &new_releaser);
    f.client.extend_refund_after(&id, &3_000);
    assert_eq!(f.client.get_escrow(&id).refund_after, Some(3_000));

    // Old releaser can no longer release; new releaser pays new payee
    assert_eq!(
        f.client.try_release_milestone(&id, &1, &f.releaser),
        Err(Ok(Error::Unauthorized))
    );
    f.client.release_milestone(&id, &1, &new_releaser);
    assert_eq!(f.token.balance(&f.payee), 400);
    assert_eq!(f.token.balance(&new_payee), 600);
    assert_eq!(f.client.get_status(&id), EscrowStatus::Released);
}
