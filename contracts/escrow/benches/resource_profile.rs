#![allow(deprecated)]

//! Resource profile for the public escrow entry points.
//!
//! `cargo bench --bench resource_profile` measures the Soroban native budget for
//! one successful call per function and writes a machine-readable snapshot:
//!
//! ```text
//! {"format": 1, "profile_method": "...", "runs": 2, "functions": {
//!   "create_escrow": {"cpu_instructions": 494344, "memory_bytes": 167118}, ...}}
//! ```
//!
//! The JSON goes to stdout, or to a file with `--out <path>`; the human-readable
//! table goes to stderr so a redirect of stdout stays valid JSON. Each function
//! is measured in its own fresh environment, and the whole profile is measured
//! `--runs` times (default 2) and compared: identical numbers are what makes
//! `scripts/check-resource-baseline.py` trustworthy. `--runs 1` skips that check
//! for local experiments.
//!
//! See `benchmarks/resource-profile.md` and, for updating the baseline,
//! `scripts/update-resource-baseline.py`.

use std::fmt::Write as _;
use std::process::ExitCode;
// `soroban_sdk::{String, Vec}` are in scope for the contract calls below, so the
// std types this harness builds its output with are named explicitly.
use std::string::String as StdString;

use docforum_escrow::{
    CreateItem, EscrowContract, EscrowContractClient, EscrowOptions, SettleAction, VestingSchedule,
    MAX_BATCH_SIZE, MAX_CONDITION_REF_LEN, MAX_FEE_BPS, MAX_GET_ESCROWS, MAX_GET_STATUSES,
    MAX_PAYEES, MAX_RELEASERS, MAX_SETTLE_OPS,
};
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    contract, contracterror, contractimpl,
    testutils::{Address as _, Events as _, Ledger as _},
    token::StellarAssetClient,
    xdr::{Limits, ToXdr, WriteXdr},
    Address, BytesN, Env, String, Vec,
};

/// Format of the JSON this bench writes; `--out` consumers check it.
const SNAPSHOT_FORMAT: u32 = 1;
const DEFAULT_RUNS: usize = 2;

/// Ledger time the pooled fixtures are created at; their funding deadline
/// follows it.
const CREATED_AT: u64 = 1_000;
const FUNDING_DEADLINE: u64 = CREATED_AT + 1_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
enum HookError {
    Rejected = 1,
}

/// A contract payee whose release callback succeeds. Used by the
/// `settle_many` profile so the worst case includes the cross-contract
/// `on_escrow_released` invoke, not just the token transfer.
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

const PROFILE_METHOD: &str =
    "Soroban native budget; one successful call per fresh environment; setup excluded; every run must match";

struct Fixture<'a> {
    env: Env,
    client: EscrowContractClient<'a>,
    contract: Address,
    pause_admin: Address,
    payer: Address,
    payee: Address,
    releaser: Address,
    token: Address,
}

fn fixture() -> Fixture<'static> {
    fixture_with_allowlist_size(0)
}

/// A non-empty allowlist lets `get_allowed_tokens` measure its return shape.
/// The constructor has no contract-level count limit; two addresses match the
/// largest configured list already used by the repository's allowlist tests.
fn fixture_with_allowlist_size(allowlist_size: u32) -> Fixture<'static> {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(admin).address();
    let asset = StellarAssetClient::new(&env, &token);
    let payer = Address::generate(&env);
    let payee = Address::generate(&env);
    let releaser = Address::generate(&env);
    asset.mint(&payer, &10_000);
    // The constructor also takes the immutable pause admin (docs/adr/0011).
    let pause_admin = Address::generate(&env);
    let mut allowed_tokens = Vec::new(&env);
    if allowlist_size > 0 {
        allowed_tokens.push_back(token.clone());
        for _ in 1..allowlist_size {
            allowed_tokens.push_back(Address::generate(&env));
        }
    }
    let contract = env.register(
        EscrowContract,
        (
            allowed_tokens,
            pause_admin.clone(),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
        ),
    );
    let client = EscrowContractClient::new(&env, &contract);
    Fixture {
        env,
        client,
        contract,
        pause_admin,
        payer,
        payee,
        releaser,
        token,
    }
}

impl Fixture<'_> {
    /// The longest `condition_ref` the contract accepts (threat model T10).
    fn long_ref(&self) -> String {
        String::from_str(&self.env, &"r".repeat(MAX_CONDITION_REF_LEN as usize))
    }

    fn create(&self) -> u64 {
        self.client.create_escrow(
            &self.payer,
            &self.payee,
            &self.token,
            &100,
            &String::from_str(&self.env, "resource-profile"),
            &self.releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
        )
    }

    /// Worst-case settlement input: the maximum fee, an opted-in payee
    /// callback and the longest condition reference.
    fn create_fee_and_callback(&self, payee: &Address, amount: i128) -> u64 {
        self.client.create_escrow(
            &self.payer,
            payee,
            &self.token,
            &amount,
            &self.long_ref(),
            &self.releaser,
            &None,
            &true,
            &None,
            &Some(Address::generate(&self.env)),
            &Some(MAX_FEE_BPS),
        )
    }

    /// Worst-case releaser set: ten distinct addresses, threshold 1 (the
    /// highest threshold `settle_many` accepts), callback opted in and the
    /// longest condition reference.
    fn create_ten_releasers(&self, payee: &Address) -> u64 {
        self.client.create_escrow_with_releasers(
            &self.payer,
            payee,
            &self.token,
            &1_000,
            &self.long_ref(),
            &self.ten_releasers(),
            &1,
            &None,
            &true,
            &None,
        )
    }

    fn ten_releasers(&self) -> Vec<Address> {
        let mut releasers = Vec::new(&self.env);
        releasers.push_back(self.releaser.clone());
        for _ in 1..MAX_RELEASERS {
            releasers.push_back(Address::generate(&self.env));
        }
        releasers
    }

    /// Eight unique recipients and equal shares; the first recipient is the
    /// registered hook payee when the split enables its callback.
    fn split_payees(&self, first_payee: &Address) -> Vec<docforum_escrow::PayeeShare> {
        let mut payees = Vec::new(&self.env);
        payees.push_back(docforum_escrow::PayeeShare {
            payee: first_payee.clone(),
            basis_points: 10_000 / MAX_PAYEES,
        });
        for _ in 1..MAX_PAYEES {
            payees.push_back(docforum_escrow::PayeeShare {
                payee: Address::generate(&self.env),
                basis_points: 10_000 / MAX_PAYEES,
            });
        }
        payees
    }

    /// Tops the payer up for the batch fixtures, which lock far more than the
    /// single-escrow default mint. Done here rather than in `fixture()` so
    /// the existing per-function baselines are measured exactly as before.
    fn fund_payer(&self) {
        StellarAssetClient::new(&self.env, &self.token).mint(&self.payer, &10_000_000);
    }

    fn create_pooled(&self, target: i128) -> u64 {
        self.env.ledger().set_timestamp(CREATED_AT);
        self.client.create_pooled_escrow(
            &self.payer,
            &self.payee,
            &self.token,
            &target,
            &self.long_ref(),
            &self.releaser,
            &FUNDING_DEADLINE,
        )
    }
}

/// One measured function, in the order it was profiled.
struct Measurement {
    name: &'static str,
    cpu_instructions: u64,
    memory_bytes: u64,
}

impl Measurement {
    fn to_json(&self) -> StdString {
        format!(
            "        {:?}: {{\"cpu_instructions\": {}, \"memory_bytes\": {}}}",
            self.name, self.cpu_instructions, self.memory_bytes
        )
    }
}

fn measure(name: &'static str, env: &Env, operation: impl FnOnce()) -> Measurement {
    env.cost_estimate().budget().reset_tracker();
    operation();
    Measurement {
        name,
        cpu_instructions: env.cost_estimate().budget().cpu_instruction_cost(),
        memory_bytes: env.cost_estimate().budget().memory_bytes_cost(),
    }
}

/// Profile a read-only contract simulation and report the storage reads and
/// serialized return size alongside its CPU and memory budget.
fn measure_query<T: ToXdr + Clone>(
    name: &'static str,
    env: &Env,
    operation: impl FnOnce() -> T,
) -> (Measurement, T) {
    env.cost_estimate().budget().reset_tracker();
    let result = operation();
    let measurement = Measurement {
        name,
        cpu_instructions: env.cost_estimate().budget().cpu_instruction_cost(),
        memory_bytes: env.cost_estimate().budget().memory_bytes_cost(),
    };
    let resources = env.cost_estimate().resources();
    let return_bytes = result.clone().to_xdr(env).len();
    let event_bytes: usize = env
        .events()
        .all()
        .events()
        .iter()
        .map(|event| event.to_xdr(Limits::none()).unwrap().len())
        .sum();
    eprintln!(
        "{name}: cpu_insns={}, memory_bytes={}, disk_read_entries={}, memory_read_entries={}, disk_read_bytes={}, return_bytes={return_bytes}, events_bytes={event_bytes}",
        measurement.cpu_instructions,
        measurement.memory_bytes,
        resources.disk_read_entries,
        resources.memory_read_entries,
        resources.disk_read_bytes,
    );
    (measurement, result)
}

/// Like `measure`, plus (on stderr) the ledger footprint the call modelled and
/// the XDR size of the events it emitted. For the batch entry points those are
/// the Mainnet per-transaction limits a batch can hit (docs/adr/0012).
fn measure_with_events(name: &'static str, env: &Env, operation: impl FnOnce()) -> Measurement {
    let measurement = measure(name, env, operation);
    let resources = env.cost_estimate().resources();
    let events_bytes: usize = env
        .events()
        .all()
        .events()
        .iter()
        .map(|event| event.to_xdr(Limits::none()).unwrap().len())
        .sum();
    eprintln!(
        "{name}: cpu_insns={}, memory_bytes={}, events_bytes={events_bytes}, write_entries={}, write_bytes={}",
        measurement.cpu_instructions,
        measurement.memory_bytes,
        resources.write_entries,
        resources.write_bytes,
    );
    measurement
}

/// Measure every profiled function once, each in its own fresh environment.
fn profile_once() -> std::vec::Vec<Measurement> {
    let mut measurements: std::vec::Vec<Measurement> = std::vec::Vec::new();

    let f = fixture();
    measurements.push(measure("create_escrow", &f.env, || {
        f.create();
    }));

    let f = fixture();
    measurements.push(measure("create_escrow_release_time", &f.env, || {
        f.client.create_escrow_release_time(
            &f.payer,
            &f.payee,
            &f.token,
            &100,
            &String::from_str(&f.env, "resource-profile"),
            &f.releaser,
            &None,
            &false,
            &None,
            &Some(1_000),
            &None,
            &None,
        );
    }));

    let f = fixture();
    measurements.push(measure("create_escrow_with_acceptance", &f.env, || {
        f.client.create_escrow_with_acceptance(
            &f.payer,
            &f.payee,
            &f.token,
            &100,
            &String::from_str(&f.env, "resource-profile"),
            &f.releaser,
            &None,
            &true,
            &None,
        );
    }));

    let f = fixture();
    let releasers = soroban_sdk::vec![&f.env, f.releaser.clone()];
    measurements.push(measure("create_escrow_with_releasers", &f.env, || {
        f.client.create_escrow_with_releasers(
            &f.payer,
            &f.payee,
            &f.token,
            &100,
            &String::from_str(&f.env, "resource-profile"),
            &releasers,
            &1,
            &None,
            &false,
            &None,
        );
    }));

    let f = fixture();
    let options = EscrowOptions {
        releasers: soroban_sdk::vec![&f.env, f.releaser.clone()],
        threshold: 1,
        refund_after: None,
        release_not_before: None,
        notify_payee: false,
        requires_acceptance: false,
        refund_to: None,
        fee_recipient: None,
        fee_bps: None,
    };
    measurements.push(measure("create_escrow_with_options", &f.env, || {
        f.client.create_escrow_with_options(
            &f.payer,
            &f.payee,
            &f.token,
            &100,
            &String::from_str(&f.env, "resource-profile"),
            &options,
        );
    }));

    // Largest supported split: eight distinct recipients, maximum fee,
    // maximum condition_ref, a refund deadline and the first-payee callback.
    let f = fixture();
    let hook = f.env.register(PayeeHook, ());
    let payees = f.split_payees(&hook);
    let condition_ref = f.long_ref();
    let fee_recipient = Address::generate(&f.env);
    measurements.push(measure_with_events("create_split_escrow", &f.env, || {
        f.client.create_split_escrow(
            &f.payer,
            &payees,
            &f.token,
            &1_000,
            &condition_ref,
            &f.releaser,
            &Some(u64::MAX),
            &true,
            &None,
            &Some(fee_recipient.clone()),
            &Some(MAX_FEE_BPS),
        );
    }));

    let f = fixture();
    let hook = f.env.register(PayeeHook, ());
    let condition_ref = f.long_ref();
    let fee_recipient = Address::generate(&f.env);
    measurements.push(measure("create_escrow_with_uniqueness", &f.env, || {
        f.client.create_escrow_with_uniqueness(
            &f.payer,
            &hook,
            &f.token,
            &1_000,
            &condition_ref,
            &f.releaser,
            &Some(u64::MAX),
            &true,
            &None,
            &Some(fee_recipient.clone()),
            &Some(MAX_FEE_BPS),
            &true,
        );
    }));

    let f = fixture();
    let id = f.client.create_escrow_with_acceptance(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &String::from_str(&f.env, "resource-profile"),
        &f.releaser,
        &None,
        &true,
        &None,
    );
    measurements.push(measure("accept", &f.env, || {
        f.client.accept(&id, &f.payee);
    }));

    let f = fixture();
    let id = f.create();
    let (measurement, status) = measure_query("get_status", &f.env, || f.client.get_status(&id));
    assert_eq!(status, docforum_escrow::EscrowStatus::Funded);
    measurements.push(measurement);

    let f = fixture();
    let id = f.create();
    let (measurement, escrow) = measure_query("get_escrow", &f.env, || f.client.get_escrow(&id));
    assert_eq!(escrow.status, docforum_escrow::EscrowStatus::Funded);
    measurements.push(measurement);

    // The cap is 24 funded ids. Each stored record uses the largest supported
    // payee list, maximum fee, maximum condition_ref, refund deadline and
    // callback flag.
    let f = fixture();
    f.fund_payer();
    let hook = f.env.register(PayeeHook, ());
    let condition_ref = f.long_ref();
    let mut ids = Vec::new(&f.env);
    for _ in 0..MAX_GET_ESCROWS {
        let payees = f.split_payees(&hook);
        ids.push_back(f.client.create_split_escrow(
            &f.payer,
            &payees,
            &f.token,
            &1_000,
            &condition_ref,
            &f.releaser,
            &Some(u64::MAX),
            &true,
            &None,
            &Some(Address::generate(&f.env)),
            &Some(MAX_FEE_BPS),
        ));
    }
    let (measurement, records) =
        measure_query("get_escrows", &f.env, || f.client.get_escrows(&ids));
    assert_eq!(records.len(), MAX_GET_ESCROWS);
    assert!(records.iter().all(|record| record
        .is_some_and(|escrow| escrow.status == docforum_escrow::EscrowStatus::Funded)));
    measurements.push(measurement);

    // Worst-case batch status read: MAX_GET_STATUSES distinct settled ids so
    // every lookup hits persistent storage (`DataKey::Status`).
    let f = fixture();
    f.fund_payer();
    let mut status_ids = Vec::new(&f.env);
    for _ in 0..MAX_GET_STATUSES {
        let id = f.create();
        f.client.release(&id, &f.releaser);
        status_ids.push_back(id);
    }
    let (measurement, statuses) = measure_query("get_statuses", &f.env, || {
        f.client.get_statuses(&status_ids)
    });
    assert_eq!(statuses.len(), MAX_GET_STATUSES);
    assert!(statuses
        .iter()
        .all(|status| status == Some(docforum_escrow::EscrowStatus::Released)));
    measurements.push(measurement);

    let f = fixture();
    for _ in 0..MAX_GET_ESCROWS {
        f.create();
    }
    let (measurement, next_id) =
        measure_query("next_escrow_id", &f.env, || f.client.next_escrow_id());
    assert_eq!(next_id, u64::from(MAX_GET_ESCROWS));
    measurements.push(measurement);

    let f = fixture();
    let hook = f.env.register(PayeeHook, ());
    let condition_ref = f.long_ref();
    let fee_recipient = Address::generate(&f.env);
    let unique_id = f.client.create_escrow_with_uniqueness(
        &f.payer,
        &hook,
        &f.token,
        &1_000,
        &condition_ref,
        &f.releaser,
        &Some(u64::MAX),
        &true,
        &None,
        &Some(fee_recipient),
        &Some(MAX_FEE_BPS),
        &true,
    );
    let (measurement, found_id) = measure_query("get_unique_escrow", &f.env, || {
        f.client.get_unique_escrow(&f.payer, &condition_ref)
    });
    assert_eq!(found_id, Some(unique_id));
    measurements.push(measurement);

    let f = fixture();
    f.env.ledger().set_timestamp(CREATED_AT);
    let pooled_id = f.client.create_pooled_release_deadline(
        &f.payer,
        &f.payee,
        &f.token,
        &1_000,
        &f.long_ref(),
        &f.releaser,
        &FUNDING_DEADLINE,
        &Some(FUNDING_DEADLINE + 1_000),
    );
    let (measurement, pooled) =
        measure_query("get_pooled", &f.env, || f.client.get_pooled(&pooled_id));
    assert_eq!(pooled.funding_target, 1_000);
    assert_eq!(pooled.release_deadline, Some(FUNDING_DEADLINE + 1_000));
    measurements.push(measurement);

    let f = fixture();
    let pooled_id = f.create_pooled(1_000);
    let contributor = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&contributor, &1_000);
    f.client.contribute(&pooled_id, &contributor, &1_000);
    let (measurement, contribution) = measure_query("get_contribution", &f.env, || {
        f.client.get_contribution(&pooled_id, &contributor)
    });
    assert_eq!(contribution.unwrap().amount, 1_000);
    measurements.push(measurement);

    let f = fixture_with_allowlist_size(2);
    let (measurement, allowed_tokens) = measure_query("get_allowed_tokens", &f.env, || {
        f.client.get_allowed_tokens()
    });
    assert_eq!(allowed_tokens.len(), 2);
    measurements.push(measurement);

    let f = fixture();
    f.env.ledger().set_timestamp(CREATED_AT);
    let condition_ref = f.long_ref();
    let id = f.client.create_escrow(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &condition_ref,
        &f.releaser,
        &Some(FUNDING_DEADLINE),
        &false,
        &None,
        &None,
        &None,
    );
    measurements.push(measure("extend_refund_after", &f.env, || {
        f.client
            .extend_refund_after(&id, &(FUNDING_DEADLINE + 1_000));
    }));

    let f = fixture();
    let releasers = f.ten_releasers();
    let condition_ref = f.long_ref();
    let id = f.client.create_escrow_with_releasers(
        &f.payer,
        &f.payee,
        &f.token,
        &1_000,
        &condition_ref,
        &releasers,
        &MAX_RELEASERS,
        &Some(u64::MAX),
        &false,
        &None,
    );
    let old_releaser = releasers.get(0).unwrap();
    let new_releaser = Address::generate(&f.env);
    measurements.push(measure("rotate_releaser_with_approvals", &f.env, || {
        f.client
            .rotate_releaser_with_approvals(&id, &releasers, &old_releaser, &new_releaser);
    }));

    let f = fixture();
    let releasers = f.ten_releasers();
    let condition_ref = f.long_ref();
    measurements.push(measure_with_events(
        "create_pooled_quorum_escrow",
        &f.env,
        || {
            f.client.create_pooled_quorum_escrow(
                &f.payer,
                &f.payee,
                &f.token,
                &1_000,
                &condition_ref,
                &releasers,
                &MAX_RELEASERS,
                &FUNDING_DEADLINE,
            );
        },
    ));

    let f = fixture();
    let id = f.create();
    let replacement = Address::generate(&f.env);
    measurements.push(measure("rotate_releaser", &f.env, || {
        f.client.rotate_releaser(&id, &f.releaser, &replacement);
    }));

    let f = fixture();
    let id = f.create();
    measurements.push(measure("top_up", &f.env, || {
        f.client.top_up(&id, &f.payer, &10);
    }));

    let f = fixture();
    let id = f.create();
    measurements.push(measure("release", &f.env, || {
        f.client.release(&id, &f.releaser);
    }));

    // The named split variant releases to all eight recipients, with the
    // maximum fee and a successful callback on the first recipient.
    let f = fixture();
    let hook = f.env.register(PayeeHook, ());
    let split_payees = f.split_payees(&hook);
    let split_id = f.client.create_split_escrow(
        &f.payer,
        &split_payees,
        &f.token,
        &1_000,
        &f.long_ref(),
        &f.releaser,
        &Some(u64::MAX),
        &true,
        &None,
        &Some(Address::generate(&f.env)),
        &Some(MAX_FEE_BPS),
    );
    measurements.push(measure_with_events("release_split_8", &f.env, || {
        f.client.release(&split_id, &f.releaser);
    }));

    let f = fixture();
    let hook = f.env.register(PayeeHook, ());
    let id = f.create_fee_and_callback(&hook, 1_000);
    measurements.push(measure("settle", &f.env, || {
        f.client.settle(&id, &f.releaser, &500);
    }));

    let f = fixture();
    let id = f.client.create_escrow_with_releasers(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &String::from_str(&f.env, "resource-profile"),
        &soroban_sdk::vec![&f.env, f.releaser.clone()],
        &1,
        &None,
        &false,
        &None,
    );
    let approvers = soroban_sdk::vec![&f.env, f.releaser.clone()];
    measurements.push(measure("release_with_approvals", &f.env, || {
        f.client.release_with_approvals(&id, &approvers);
    }));

    let f = fixture();
    let id = f.create();
    measurements.push(measure("refund", &f.env, || {
        f.client.refund(&id, &f.releaser);
    }));

    let f = fixture();
    let id = f.client.create_escrow_with_releasers(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &String::from_str(&f.env, "resource-profile"),
        &soroban_sdk::vec![&f.env, f.releaser.clone()],
        &1,
        &None,
        &false,
        &None,
    );
    let approvers = soroban_sdk::vec![&f.env, f.releaser.clone()];
    measurements.push(measure("refund_with_approvals", &f.env, || {
        f.client.refund_with_approvals(&id, &approvers);
    }));

    // Worst-case batch: MAX_BATCH_SIZE items, each with a distinct payee,
    // the longest condition reference and a refund deadline set.
    let f = fixture();
    f.fund_payer();
    let mut items = Vec::new(&f.env);
    for _ in 0..MAX_BATCH_SIZE {
        items.push_back(CreateItem {
            payee: Address::generate(&f.env),
            token: f.token.clone(),
            amount: 1_000,
            condition_ref: f.long_ref(),
            releaser: f.releaser.clone(),
            refund_after: Some(u64::MAX),
        });
    }
    f.env.cost_estimate().budget().reset_unlimited();
    measurements.push(measure_with_events("create_escrows", &f.env, || {
        let ids = f.client.create_escrows(&f.payer, &items);
        assert_eq!(ids.len(), MAX_BATCH_SIZE);
    }));

    // Worst-case batch: MAX_SETTLE_OPS releases, each escrow carrying the
    // maximum fee and an opted-in payee callback, with the longest
    // condition reference.
    let f = fixture();
    f.fund_payer();
    let hook = f.env.register(PayeeHook, ());
    let mut ops = Vec::new(&f.env);
    for _ in 0..MAX_SETTLE_OPS {
        let id = f.create_fee_and_callback(&hook, 1_000);
        ops.push_back((id, SettleAction::Release));
    }
    f.env.cost_estimate().budget().reset_unlimited();
    measurements.push(measure_with_events("settle_many", &f.env, || {
        let results = f.client.settle_many(&f.releaser, &ops);
        assert_eq!(results.len(), MAX_SETTLE_OPS);
        assert!(results.iter().all(|r| r.is_ok()));
    }));

    // Releaser-set comparison for the same worst-case batch size. A protocol
    // fee and a ten-address releaser set cannot both be set at creation
    // (only `create_escrow*` takes a fee), so the fee + callback shape above
    // is the baseline and this measures the other expensive dimension.
    let f = fixture();
    f.fund_payer();
    let hook = f.env.register(PayeeHook, ());
    let mut ops = Vec::new(&f.env);
    for _ in 0..MAX_SETTLE_OPS {
        let id = f.create_ten_releasers(&hook);
        ops.push_back((id, SettleAction::Release));
    }
    f.env.cost_estimate().budget().reset_unlimited();
    // Printed on stderr only: the baseline holds one entry per public function.
    let _ = measure_with_events("settle_many_ten_releasers", &f.env, || {
        let results = f.client.settle_many(&f.releaser, &ops);
        assert_eq!(results.len(), MAX_SETTLE_OPS);
        assert!(results.iter().all(|r| r.is_ok()));
    });

    let f = fixture();
    measurements.push(measure("create_pooled_escrow", &f.env, || {
        f.create_pooled(1_000);
    }));

    let f = fixture();
    f.env.ledger().set_timestamp(CREATED_AT);
    let condition_ref = f.long_ref();
    let funding_deadline = FUNDING_DEADLINE;
    let release_deadline = FUNDING_DEADLINE + 1_000;
    measurements.push(measure("create_pooled_release_deadline", &f.env, || {
        f.client.create_pooled_release_deadline(
            &f.payer,
            &f.payee,
            &f.token,
            &1_000,
            &condition_ref,
            &f.releaser,
            &funding_deadline,
            &Some(release_deadline),
        );
    }));

    let f = fixture();
    let id = f.create_pooled(1_000);
    let contributor = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&contributor, &1_000);
    measurements.push(measure("contribute", &f.env, || {
        f.client.contribute(&id, &contributor, &1_000);
    }));

    // A failed round: the deadline has passed with the target unmet, so the
    // contributor pulls their full recorded amount back.
    let f = fixture();
    let id = f.create_pooled(1_000);
    let contributor = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.token).mint(&contributor, &400);
    f.client.contribute(&id, &contributor, &400);
    f.env.ledger().set_timestamp(FUNDING_DEADLINE);
    measurements.push(measure("claim_refund", &f.env, || {
        f.client.claim_refund(&id, &contributor);
    }));

    // This permissionless close path is only valid for a failed round that
    // has no contribution records; contributors close their own rounds via
    // `claim_refund` instead.
    let f = fixture();
    let id = f.create_pooled(1_000);
    f.env.ledger().set_timestamp(FUNDING_DEADLINE);
    measurements.push(measure("close_failed_round", &f.env, || {
        f.client.close_failed_round(&id);
    }));

    let f = fixture();
    let id = f.client.create_escrow_with_acceptance(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &String::from_str(&f.env, "resource-profile"),
        &f.releaser,
        &None,
        &true,
        &None,
    );
    measurements.push(measure("cancel", &f.env, || {
        f.client.cancel(&id, &f.payer);
    }));

    let f = fixture();
    let schedule = VestingSchedule {
        start: 1_000,
        end: 10_000,
        cliff: Some(5_000),
    };
    measurements.push(measure("create_streamed_escrow", &f.env, || {
        f.client.create_streamed_escrow(
            &f.payer,
            &f.payee,
            &f.token,
            &1_000,
            &f.long_ref(),
            &f.releaser,
            &None,
            &schedule,
        );
    }));

    let f = fixture();
    f.env.ledger().set_timestamp(1_000);
    let schedule = VestingSchedule {
        start: 1_000,
        end: 10_000,
        cliff: Some(5_000),
    };
    let id = f.client.create_streamed_escrow(
        &f.payer,
        &f.payee,
        &f.token,
        &1_000,
        &f.long_ref(),
        &f.releaser,
        &None,
        &schedule,
    );
    f.env.ledger().set_timestamp(5_000);
    let (measurement, vesting) = measure_query("get_vesting", &f.env, || f.client.get_vesting(&id));
    assert_eq!(vesting.total_amount, 1_000);
    measurements.push(measurement);

    let f = fixture();
    f.env.ledger().set_timestamp(1_000);
    let schedule = VestingSchedule {
        start: 1_000,
        end: 10_000,
        cliff: Some(5_000),
    };
    let id = f.client.create_streamed_escrow(
        &f.payer,
        &f.payee,
        &f.token,
        &1_000,
        &f.long_ref(),
        &f.releaser,
        &None,
        &schedule,
    );
    f.env.ledger().set_timestamp(10_000);
    measurements.push(measure("withdraw", &f.env, || {
        f.client.withdraw(&id, &f.payee);
    }));

    let f = fixture();
    f.env.ledger().set_timestamp(CREATED_AT);
    measurements.push(measure("create_schedule", &f.env, || {
        f.client.create_schedule(
            &f.payer,
            &f.payee,
            &f.token,
            &100,
            &f.long_ref(),
            &f.releaser,
            &None,
            &1_000,
            &3,
            &FUNDING_DEADLINE,
        );
    }));

    let f = fixture();
    f.env.ledger().set_timestamp(CREATED_AT);
    let schedule_id = f.client.create_schedule(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &f.long_ref(),
        &f.releaser,
        &None,
        &1_000,
        &3,
        &FUNDING_DEADLINE,
    );
    StellarAssetClient::new(&f.env, &f.token).approve(
        &f.payer,
        &f.contract,
        &300,
        &(f.env.ledger().get().sequence_number + 100_000),
    );
    f.env.ledger().set_timestamp(FUNDING_DEADLINE);
    f.client.fund_next(&schedule_id);
    f.env.ledger().set_timestamp(FUNDING_DEADLINE + 1_000);
    f.client.fund_next(&schedule_id);
    f.env.ledger().set_timestamp(FUNDING_DEADLINE + 2_000);
    measurements.push(measure("fund_next", &f.env, || {
        f.client.fund_next(&schedule_id);
    }));

    let f = fixture();
    let schedule_id = f.client.create_schedule(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &f.long_ref(),
        &f.releaser,
        &None,
        &1_000,
        &3,
        &FUNDING_DEADLINE,
    );
    measurements.push(measure("cancel_schedule", &f.env, || {
        f.client.cancel_schedule(&schedule_id, &f.payer);
    }));

    let f = fixture();
    let schedule_id = f.client.create_schedule(
        &f.payer,
        &f.payee,
        &f.token,
        &100,
        &f.long_ref(),
        &f.releaser,
        &None,
        &1_000,
        &3,
        &FUNDING_DEADLINE,
    );
    let (measurement, schedule) = measure_query("get_schedule", &f.env, || {
        f.client.get_schedule(&schedule_id)
    });
    assert_eq!(schedule.periods_funded, 0);
    measurements.push(measurement);

    let f = fixture();
    let signing_key = SigningKey::from_bytes(&[7u8; 32]);
    let attester = BytesN::from_array(&f.env, signing_key.verifying_key().as_bytes());
    let id = f.client.create_escrow_with_attester(
        &f.payer,
        &f.payee,
        &f.token,
        &1_000,
        &f.long_ref(),
        &f.releaser,
        &None,
        &false,
        &None,
        &Some(attester),
    );
    let mut message = b"docforum-escrow:release-attestation:v1".to_vec();
    let strkey = f.contract.to_string();
    let mut contract_bytes = [0u8; 56];
    strkey.copy_into_slice(&mut contract_bytes);
    message.extend_from_slice(&contract_bytes);
    message.extend_from_slice(&f.env.ledger().network_id().to_array());
    message.extend_from_slice(&id.to_be_bytes());
    message.extend_from_slice(b"release");
    let signature = signing_key.sign(&message);
    let signature = BytesN::from_array(&f.env, &signature.to_bytes());
    measurements.push(measure("release_with_attestation", &f.env, || {
        f.client.release_with_attestation(&id, &signature);
    }));

    let f = fixture();
    let signing_key = SigningKey::from_bytes(&[7u8; 32]);
    let attester = BytesN::from_array(&f.env, signing_key.verifying_key().as_bytes());
    measurements.push(measure("create_escrow_with_attester", &f.env, || {
        f.client.create_escrow_with_attester(
            &f.payer,
            &f.payee,
            &f.token,
            &1_000,
            &f.long_ref(),
            &f.releaser,
            &None,
            &false,
            &None,
            &Some(attester.clone()),
        );
    }));

    let f = fixture();
    let id = f.create();
    let new_payee = Address::generate(&f.env);
    measurements.push(measure("transfer_payee", &f.env, || {
        f.client.transfer_payee(&id, &f.payee, &new_payee);
    }));

    let f = fixture();
    measurements.push(measure("pause", &f.env, || {
        f.client.pause(&f.pause_admin);
    }));

    let f = fixture();
    f.client.pause(&f.pause_admin);
    measurements.push(measure("unpause", &f.env, || {
        f.client.unpause(&f.pause_admin);
    }));

    // Two funded escrows so the liability read is not trivially zero.
    let f = fixture();
    f.create();
    f.create();
    let (measurement, (_, liabilities)) =
        measure_query("solvency", &f.env, || f.client.solvency(&f.token));
    assert_eq!(liabilities, 200);
    measurements.push(measurement);

    measurements
}

/// Explain why two runs disagree, if they do.
fn determinism_failure(
    first: &[Measurement],
    other: &[Measurement],
    run: usize,
) -> Option<StdString> {
    if first.len() != other.len() {
        return Some(format!(
            "run 1 profiled {} functions but run {} profiled {}",
            first.len(),
            run,
            other.len()
        ));
    }
    for (a, b) in first.iter().zip(other) {
        if a.name != b.name {
            return Some(format!(
                "run 1 measured {:?} where run {} measured {:?}",
                a.name, run, b.name
            ));
        }
        if a.cpu_instructions != b.cpu_instructions || a.memory_bytes != b.memory_bytes {
            return Some(format!(
                "{:?}: run 1 measured cpu_instructions={} memory_bytes={}, run {} measured cpu_instructions={} memory_bytes={}",
                a.name,
                a.cpu_instructions,
                a.memory_bytes,
                run,
                b.cpu_instructions,
                b.memory_bytes
            ));
        }
    }
    None
}

fn snapshot_json(measurements: &[Measurement], runs: usize) -> StdString {
    let mut json = StdString::new();
    let _ = writeln!(json, "{{");
    let _ = writeln!(json, "  \"format\": {SNAPSHOT_FORMAT},");
    let _ = writeln!(json, "  \"profile_method\": {PROFILE_METHOD:?},");
    let _ = writeln!(json, "  \"runs\": {runs},");
    let _ = writeln!(json, "  \"functions\": {{");
    for (index, measurement) in measurements.iter().enumerate() {
        let comma = if index + 1 == measurements.len() {
            ""
        } else {
            ","
        };
        let _ = writeln!(json, "{}{comma}", measurement.to_json());
    }
    let _ = writeln!(json, "  }}");
    let _ = writeln!(json, "}}");
    json
}

fn print_table(measurements: &[Measurement]) {
    eprintln!(
        "{:<32} {:>12} {:>12}",
        "function", "cpu_insns", "memory_bytes"
    );
    for measurement in measurements {
        eprintln!(
            "{:<32} {:>12} {:>12}",
            measurement.name, measurement.cpu_instructions, measurement.memory_bytes
        );
    }
}

struct Options {
    out: Option<StdString>,
    runs: usize,
}

fn parse_options(mut args: impl Iterator<Item = StdString>) -> Result<Options, StdString> {
    let mut options = Options {
        out: None,
        runs: DEFAULT_RUNS,
    };
    while let Some(arg) = args.next() {
        match arg.as_str() {
            // cargo passes `--bench` to a `harness = false` binary.
            "--bench" => {}
            "--out" => {
                options.out = Some(
                    args.next()
                        .ok_or_else(|| "--out needs a path".to_string())?,
                );
            }
            "--runs" => {
                let value = args
                    .next()
                    .ok_or_else(|| "--runs needs a count".to_string())?;
                options.runs = value
                    .parse()
                    .map_err(|_| format!("--runs expects a positive integer, got {value:?}"))?;
                if options.runs == 0 {
                    return Err("--runs expects a positive integer, got 0".to_string());
                }
            }
            "--help" | "-h" => {
                return Err(
                    "usage: cargo bench --bench resource_profile -- [--out <path>] [--runs <n>]"
                        .to_string(),
                )
            }
            other => return Err(format!("unknown argument {other:?}")),
        }
    }
    Ok(options)
}

fn run() -> Result<(), StdString> {
    let options = parse_options(std::env::args().skip(1))?;
    if options.runs == 1 {
        eprintln!("warning: --runs 1 skips the determinism check");
    }

    let runs: std::vec::Vec<std::vec::Vec<Measurement>> =
        (0..options.runs).map(|_| profile_once()).collect();
    let first = &runs[0];
    for (index, other) in runs.iter().enumerate().skip(1) {
        if let Some(failure) = determinism_failure(first, other, index + 1) {
            return Err(format!(
                "resource profile is not deterministic: {failure}\n\
                 The baseline check depends on identical numbers, so fix the measurement before relying on it."
            ));
        }
    }

    print_table(first);
    let json = snapshot_json(first, options.runs);
    match options.out {
        Some(path) => std::fs::write(&path, format!("{json}\n"))
            .map_err(|error| format!("can't write {path}: {error}"))?,
        None => println!("{json}"),
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
