#![no_main]

use docforum_escrow::{EscrowContract, EscrowContractClient, VestingSchedule};
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::StellarAssetClient,
    Address, Env, String, Vec,
};

const START_BALANCE: i128 = 10_000_000;

fn run(input: &[u8]) {
    if input.len() < 16 {
        return;
    }
    let mut env = Env::default();
    env.set_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(admin).address();
    let asset = StellarAssetClient::new(&env, &token);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &START_BALANCE);
    let contract = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(&env),
            Address::generate(&env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract);

    let amount = i128::from(u32::from_le_bytes(input[0..4].try_into().unwrap()) % 100_000 + 1);
    let random_start = u64::from_le_bytes(input[4..12].try_into().unwrap());
    let start = if input[12] & 1 == 0 {
        random_start % 10_000
    } else {
        u64::MAX.saturating_sub(random_start % 1_000_000)
    };
    let span = u64::from(u32::from_le_bytes(input[12..16].try_into().unwrap()) % 20_000 + 1);
    let end = start.saturating_add(span);
    let cliff = if input.get(16).is_some_and(|byte| *byte & 1 == 0) {
        Some(start.saturating_add(span / 2).min(end))
    } else {
        None
    };
    let schedule = VestingSchedule { start, end, cliff };

    if start < end
        && cliff.map_or(true, |cliff| (start..=end).contains(&cliff))
        && amount <= START_BALANCE
    {
        if let Ok(Ok(escrow_id)) = client.try_create_streamed_escrow(
            &payer,
            &payee,
            &token,
            &amount,
            &String::from_str(&env, "fuzz-stream"),
            &releaser,
            &None,
            &schedule,
        ) {
            let escrow_id = escrow_id;
            let jump = u64::from(input.get(17).copied().unwrap_or(0));
            env.ledger()
                .set_timestamp(start.saturating_add(jump % span.saturating_add(1)));
            let before = client.get_vesting(&escrow_id);
            assert!(before.withdrawn_amount <= before.vested_amount);
            assert!(before.vested_amount <= before.total_amount);
            if before.claimable_amount > 0 {
                let paid = client.withdraw(&escrow_id, &payee);
                assert!(paid <= before.claimable_amount);
                let (_, liabilities) = client.solvency(&token);
                assert!(liabilities >= 0);
            }
            let after = client.get_vesting(&escrow_id);
            assert!(after.withdrawn_amount <= after.vested_amount);
            assert!(after.vested_amount <= after.total_amount);
            let _ = client.try_refund(&escrow_id, &releaser);
        }
    }

    let period = u64::from(input.get(18).copied().unwrap_or(1)).max(1);
    let periods = u32::from(input.get(19).copied().unwrap_or(1))
        .max(1)
        .min(16);
    let period_amount = i128::from(periods).min(amount).max(1);
    if let Ok(Ok(schedule_id)) = client.try_create_schedule(
        &payer,
        &payee,
        &token,
        &period_amount,
        &String::from_str(&env, "fuzz-recurring"),
        &releaser,
        &None,
        &period,
        &periods,
        &1_000,
    ) {
        asset.approve(
            &payer,
            &contract,
            &(period_amount * i128::from(periods)),
            &(env.ledger().get().sequence_number + 100_000),
        );
        env.ledger().set_timestamp(1_000);
        let funded_before = client.get_schedule(&schedule_id).periods_funded;
        if matches!(client.try_fund_next(&schedule_id), Ok(Ok(_))) {
            let funded_after = client.get_schedule(&schedule_id).periods_funded;
            assert_eq!(funded_after, funded_before + 1);
            assert!(funded_after <= periods);
        }
        let _ = client.try_cancel_schedule(&schedule_id, &payer);
        assert!(client.get_schedule(&schedule_id).periods_funded <= periods);
    }
}

fuzz_target!(|data: &[u8]| run(data));
