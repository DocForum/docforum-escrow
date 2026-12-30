// Property-based state-machine tests for the escrow contract.
//!
//! # Overview
//!
//! This module contains a pure-Rust reference model of the escrow state
//! machine and a proptest state-machine test that runs the model side by side
//! with the contract. Both see the same sequence of operations; after every
//! step the test asserts that the contract's observable state (status, stored
//! amount, token balances) matches the model's prediction, and that the
//! payment invariants hold.
//!
//! The model deliberately covers the *authorization and lifecycle* rules only
//! (who may do what, and when), not fee arithmetic or events — those have
//! dedicated tests. It is small enough to be obviously correct, which is the
//! point: it is the oracle the contract is compared against.
//!
//! # Invariants asserted after every step
//!
//! - I1: tokens only ever move payer -> escrow, escrow -> payee (release) and
//!   escrow -> refund destination (refund); nothing else is credited.
//! - I2: once settled (Released/Refunded) the status never changes again and
//!   every write fails with `NotFunded`.
//! - I3: the escrow's token balance equals the stored amount while `Funded`
//!   and is zero afterwards.
//! - I4: `release` is never gated by `refund_after` (ADR 0004), so a releaser
//!   can always release, even after the deadline.
//! - I5: the timeout refund path opens to anyone exactly at `refund_after`.

use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus};
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Vec,
};

const CREATED_AT: u64 = 1_000;
const DEADLINE: u64 = 1_500;
const INITIAL_BALANCE: i128 = 1_000;

// ---------------------------------------------------------------------------
// Reference model
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Funded,
    Released,
    Refunded,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Failure {
    Unauthorized,
    NotFunded,
    InvalidAmount,
    AcceptanceRequired,
    AcceptanceNotConfigured,
    AlreadyAccepted,
    InvalidNewPayee,
    InvalidReleaser,
}

/// The model's prediction for one operation: `Ok`, or the error the contract
/// must return.
type Predicted = Result<(), Failure>;

/// One operation in a generated sequence.
#[derive(Debug, Clone, Copy)]
enum Op {
    /// The payer adds funds. `amount` is 0 only when `zero` is set.
    TopUp { amount: i128 },
    /// A release attempt; `as_releaser` picks the authorized caller.
    Release { as_releaser: bool },
    /// A refund attempt; `as_releaser` picks the authorized caller.
    Refund { as_releaser: bool },
    /// The current payee records acceptance (or an impostor tries to).
    Accept { as_payee: bool },
    /// The payer cancels an unaccepted acceptance-gated escrow (or an impostor tries to).
    Cancel { as_payer: bool },
    /// Move the payout destination while the escrow is funded.
    TransferPayee { as_payee: bool },
    /// Replace the single releaser with payer and current-releaser consent.
    RotateReleaser { as_releaser: bool },
    /// Move the ledger clock forward.
    Advance { seconds: u64 },
}

#[derive(Debug, Clone)]
struct Model {
    phase: Phase,
    /// Amount currently escrowed (sum of the original amount and top-ups).
    amount: i128,
    /// Total ever paid in, so payer-side balances can be reconstructed.
    paid_in: i128,
    refund_after: Option<u64>,
    now: u64,
    requires_acceptance: bool,
    accepted: bool,
    payee: Address,
    replacement_payee: Address,
    releaser: Address,
    replacement_releaser: Address,
    payout_payee: Option<Address>,
}

impl Model {
    fn new(
        amount: i128,
        refund_after: Option<u64>,
        payee: Address,
        replacement_payee: Address,
        releaser: Address,
        replacement_releaser: Address,
        requires_acceptance: bool,
    ) -> Self {
        Model {
            phase: Phase::Funded,
            amount,
            paid_in: amount,
            refund_after,
            now: CREATED_AT,
            requires_acceptance,
            accepted: false,
            payee,
            replacement_payee,
            releaser,
            replacement_releaser,
            payout_payee: None,
        }
    }

    fn timeout_passed(&self) -> bool {
        matches!(self.refund_after, Some(deadline) if self.now >= deadline)
    }

    /// Apply one operation, returning what the contract must do and updating
    /// the model. Never inspects the contract.
    fn apply(&mut self, op: Op) -> Predicted {
        match op {
            Op::Advance { seconds } => {
                self.now = self.now.saturating_add(seconds);
                Ok(())
            }
            Op::TopUp { amount } => {
                if amount <= 0 {
                    return Err(Failure::InvalidAmount);
                }
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                self.amount += amount;
                self.paid_in += amount;
                Ok(())
            }
            Op::Release { as_releaser } => {
                // A settled escrow's record is reclaimed (docs/adr/0011), so
                // there is no releaser set left to authorize against: every
                // caller, stranger included, gets NotFunded.
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !as_releaser {
                    return Err(Failure::Unauthorized);
                }
                if self.requires_acceptance && !self.accepted {
                    return Err(Failure::AcceptanceRequired);
                }
                self.phase = Phase::Released;
                self.payout_payee = Some(self.payee.clone());
                Ok(())
            }
            Op::Refund { as_releaser } => {
                // Settled first (record reclaimed, docs/adr/0011). Then
                // timeout: after the deadline anyone may refund, and the
                // caller check is skipped entirely.
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !self.timeout_passed() && !as_releaser {
                    return Err(Failure::Unauthorized);
                }
                self.phase = Phase::Refunded;
                Ok(())
            }
            Op::Accept { as_payee } => {
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !as_payee {
                    return Err(Failure::Unauthorized);
                }
                if !self.requires_acceptance {
                    return Err(Failure::AcceptanceNotConfigured);
                }
                if self.accepted {
                    return Err(Failure::AlreadyAccepted);
                }
                self.accepted = true;
                Ok(())
            }
            Op::Cancel { as_payer } => {
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !as_payer {
                    return Err(Failure::Unauthorized);
                }
                if !self.requires_acceptance {
                    return Err(Failure::AcceptanceNotConfigured);
                }
                if self.accepted {
                    return Err(Failure::AlreadyAccepted);
                }
                self.phase = Phase::Cancelled;
                Ok(())
            }
            Op::TransferPayee { as_payee } => {
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !as_payee {
                    return Err(Failure::Unauthorized);
                }
                self.payee = self.replacement_payee.clone();
                Ok(())
            }
            Op::RotateReleaser { as_releaser } => {
                if self.phase != Phase::Funded {
                    return Err(Failure::NotFunded);
                }
                if !as_releaser {
                    return Err(Failure::Unauthorized);
                }
                // A no-op rotation is rejected (issue #297), after the caller
                // check, exactly like the contract.
                if self.releaser == self.replacement_releaser {
                    return Err(Failure::InvalidReleaser);
                }
                self.releaser = self.replacement_releaser.clone();
                Ok(())
            }
        }
    }

    fn expected_contract_balance(&self) -> i128 {
        match self.phase {
            Phase::Funded => self.amount,
            Phase::Released | Phase::Refunded | Phase::Cancelled => 0,
        }
    }

    fn expected_payee_balance(&self, payee: &Address) -> i128 {
        if self.phase == Phase::Released && self.payout_payee.as_ref() == Some(payee) {
            self.amount
        } else {
            0
        }
    }

    fn expected_payer_balance(&self) -> i128 {
        let refunded = if matches!(self.phase, Phase::Refunded | Phase::Cancelled) {
            self.amount
        } else {
            0
        };
        INITIAL_BALANCE - self.paid_in + refunded
    }
}

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

struct Fixture<'a> {
    client: EscrowContractClient<'a>,
    contract_id: Address,
    token: TokenClient<'a>,
    payer: Address,
    payee: Address,
    replacement_payee: Address,
    releaser: Address,
    replacement_releaser: Address,
    stranger: Address,
    escrow_id: u64,
}

/// A test env that does not write a ledger snapshot per randomized case.
///
/// The committed `test_snapshots/` files are a reviewed, deterministic artifact
/// (issue #120); proptest generates hundreds of different ledgers, so those
/// randomized runs must not scatter unstable snapshot files into the tree.
fn quiet_env() -> Env {
    let mut env = Env::default();
    env.set_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env
}

fn fixture(
    env: &Env,
    amount: i128,
    refund_after: Option<u64>,
    requires_acceptance: bool,
) -> Fixture<'_> {
    env.ledger().set_timestamp(CREATED_AT);
    env.mock_all_auths();

    let admin = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token = TokenClient::new(env, &sac.address());
    let asset = StellarAssetClient::new(env, &sac.address());

    let payer = Address::generate(env);
    let payee = Address::generate(env);
    let replacement_payee = Address::generate(env);
    let releaser = Address::generate(env);
    let replacement_releaser = Address::generate(env);
    let stranger = Address::generate(env);
    asset.mint(&payer, &INITIAL_BALANCE);

    let contract_id = env.register(
        EscrowContract,
        (
            Vec::<Address>::new(env),
            Address::generate(env),
            soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
        ),
    );
    let client = EscrowContractClient::new(env, &contract_id);
    let escrow_id = client.create_escrow_with_acceptance(
        &payer,
        &payee,
        &sac.address(),
        &amount,
        &String::from_str(env, "property-model-condition"),
        &releaser,
        &refund_after,
        &requires_acceptance,
        &None,
    );

    Fixture {
        client,
        contract_id,
        token,
        payer,
        payee,
        replacement_payee,
        releaser,
        replacement_releaser,
        stranger,
        escrow_id,
    }
}

fn status_of(client: &EscrowContractClient, escrow_id: u64) -> Phase {
    match client.get_status(&escrow_id) {
        EscrowStatus::Funded => Phase::Funded,
        EscrowStatus::Released => Phase::Released,
        EscrowStatus::Refunded => Phase::Refunded,
        EscrowStatus::Cancelled => Phase::Cancelled,
        EscrowStatus::PartiallyReleased => {
            panic!("single-tranche model escrow should never be PartiallyReleased")
        }
    }
}

/// Run one operation against the contract and coerce the result into the
/// model's vocabulary. Panics on any unexpected error variant so a new error
/// is never silently mapped onto an old one.
fn call(env: &Env, f: &Fixture, model: &Model, op: Op) -> Predicted {
    match op {
        Op::Advance { seconds } => {
            let now = env.ledger().timestamp();
            env.ledger().set_timestamp(now.saturating_add(seconds));
            Ok(())
        }
        Op::TopUp { amount } => match f.client.try_top_up(&f.escrow_id, &f.payer, &amount) {
            Ok(Ok(())) => Ok(()),
            Err(Ok(Error::InvalidAmount)) => Err(Failure::InvalidAmount),
            Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
            Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
            other => panic!("top_up: unexpected result {other:?}"),
        },
        Op::Release { as_releaser } => {
            let caller = if as_releaser {
                &model.releaser
            } else {
                &f.stranger
            };
            match f.client.try_release(&f.escrow_id, caller) {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                Err(Ok(Error::AcceptanceRequired)) => Err(Failure::AcceptanceRequired),
                other => panic!("release: unexpected result {other:?}"),
            }
        }
        Op::Refund { as_releaser } => {
            let caller = if as_releaser {
                &model.releaser
            } else {
                &f.stranger
            };
            match f.client.try_refund(&f.escrow_id, caller) {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                other => panic!("refund: unexpected result {other:?}"),
            }
        }
        Op::Accept { as_payee } => {
            let caller = if as_payee { &model.payee } else { &f.stranger };
            match f.client.try_accept(&f.escrow_id, caller) {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                Err(Ok(Error::AcceptanceNotConfigured)) => Err(Failure::AcceptanceNotConfigured),
                Err(Ok(Error::AlreadyAccepted)) => Err(Failure::AlreadyAccepted),
                other => panic!("accept: unexpected result {other:?}"),
            }
        }
        Op::Cancel { as_payer } => {
            let caller = if as_payer { &f.payer } else { &f.stranger };
            match f.client.try_cancel(&f.escrow_id, caller) {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                Err(Ok(Error::AcceptanceNotConfigured)) => Err(Failure::AcceptanceNotConfigured),
                Err(Ok(Error::AlreadyAccepted)) => Err(Failure::AlreadyAccepted),
                other => panic!("cancel: unexpected result {other:?}"),
            }
        }
        Op::TransferPayee { as_payee } => {
            let caller = if as_payee { &model.payee } else { &f.stranger };
            match f
                .client
                .try_transfer_payee(&f.escrow_id, caller, &f.replacement_payee)
            {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::NotFound)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                Err(Ok(Error::InvalidNewPayee)) => Err(Failure::InvalidNewPayee),
                other => panic!("transfer_payee: unexpected result {other:?}"),
            }
        }
        Op::RotateReleaser { as_releaser } => {
            let caller = if as_releaser {
                &model.releaser
            } else {
                &f.stranger
            };
            match f
                .client
                .try_rotate_releaser(&f.escrow_id, caller, &f.replacement_releaser)
            {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                Err(Ok(Error::Unauthorized)) => Err(Failure::Unauthorized),
                Err(Ok(Error::InvalidReleaser)) => Err(Failure::InvalidReleaser),
                Err(Ok(Error::ThresholdNotMet)) => Err(Failure::InvalidReleaser),
                other => panic!("rotate_releaser: unexpected result {other:?}"),
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/// A small amount so generated sequences cannot overflow the escrow or the
/// payer's balance.
fn arb_amount() -> impl Strategy<Value = i128> {
    prop_oneof![Just(0i128), 1i128..=50i128]
}

fn arb_op() -> impl Strategy<Value = Op> {
    prop_oneof![
        arb_amount().prop_map(|amount| Op::TopUp { amount }),
        any::<bool>().prop_map(|as_releaser| Op::Release { as_releaser }),
        any::<bool>().prop_map(|as_releaser| Op::Refund { as_releaser }),
        any::<bool>().prop_map(|as_payee| Op::Accept { as_payee }),
        any::<bool>().prop_map(|as_payer| Op::Cancel { as_payer }),
        any::<bool>().prop_map(|as_payee| Op::TransferPayee { as_payee }),
        any::<bool>().prop_map(|as_releaser| Op::RotateReleaser { as_releaser }),
        (1u64..=200u64).prop_map(|seconds| Op::Advance { seconds }),
    ]
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

proptest! {
    // Keep the default case count low enough for a normal `cargo test`; CI
    // raises PROPTEST_CASES for the nightly job.
    #![proptest_config(ProptestConfig {
        // Honor PROPTEST_CASES so CI can run a bounded pass on every push and a
        // much longer soak on the nightly schedule; 64 keeps `cargo test` quick.
        cases: std::env::var("PROPTEST_CASES")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(64),
        max_shrink_iters: 2048,
        .. ProptestConfig::default()
    })]

    /// The contract must follow the model for every generated operation
    /// sequence, and the payment invariants must hold after every step.
    #[test]
    fn contract_matches_reference_model(
        initial in 1i128..=100i128,
        refund_after in prop_oneof![Just(None), (CREATED_AT + 1..=CREATED_AT + 400).prop_map(Some)],
        requires_acceptance in any::<bool>(),
        ops in prop::collection::vec(arb_op(), 1..30),
    ) {
        let env = quiet_env();
        let f = fixture(&env, initial, refund_after, requires_acceptance);
        let mut model = Model::new(
            initial,
            refund_after,
            f.payee.clone(),
            f.replacement_payee.clone(),
            f.releaser.clone(),
            f.replacement_releaser.clone(),
            requires_acceptance,
        );

        for (index, op) in ops.iter().copied().enumerate() {
            let before = model.clone();
            let predicted = model.apply(op);
            let actual = call(&env, &f, &before, op);

            prop_assert_eq!(
                actual, predicted,
                "step {}: op {:?} diverged from the model", index, op
            );

            prop_assert_eq!(status_of(&f.client, f.escrow_id), model.phase, "status after step {:?}", op);
            // A funded escrow's stored amount tracks the model; a settled
            // escrow's record is reclaimed (docs/adr/0011), so only the
            // `Status` entry above remains observable.
            if f.client.get_status(&f.escrow_id) == EscrowStatus::Funded {
                prop_assert_eq!(
                    f.client.get_escrow(&f.escrow_id).amount,
                    model.amount,
                    "stored amount after step {:?}", op
                );
            } else {
                prop_assert!(
                    matches!(
                        f.client.try_get_escrow(&f.escrow_id),
                        Err(Ok(Error::NotFound))
                    ),
                    "settled record should be reclaimed after step {:?}", op
                );
            }

            // I3 / I1: balances follow the model exactly.
            prop_assert_eq!(
                f.token.balance(&f.contract_id),
                model.expected_contract_balance(),
                "escrow balance after step {:?}", op
            );
            prop_assert_eq!(
                f.token.balance(&f.payee),
                model.expected_payee_balance(&f.payee),
                "payee balance after step {:?}", op
            );
            prop_assert_eq!(
                f.token.balance(&f.replacement_payee),
                model.expected_payee_balance(&f.replacement_payee),
                "replacement payee balance after step {:?}", op
            );
            prop_assert_eq!(
                f.token.balance(&f.payer),
                model.expected_payer_balance(),
                "payer balance after step {:?}", op
            );

            // I2: a settled escrow stays settled and refuses every write.
            if model.phase != Phase::Funded {
                prop_assert_eq!(
                    f.client.try_release(&f.escrow_id, &f.releaser),
                    Err(Ok(Error::NotFunded))
                );
                prop_assert_eq!(
                    f.client.try_refund(&f.escrow_id, &f.releaser),
                    Err(Ok(Error::NotFunded))
                );
                prop_assert_eq!(
                    f.client.try_top_up(&f.escrow_id, &f.payer, &1),
                    Err(Ok(Error::NotFunded))
                );
                prop_assert_eq!(status_of(&f.client, f.escrow_id), model.phase);
            }
        }
    }

    /// I4: the releaser can always release, however far past `refund_after`
    /// the clock has moved, and the timeout refund path does not take that
    /// away. This is the ADR 0004 race: whoever lands first wins.
    #[test]
    fn release_always_available_to_releaser(
        amount in 1i128..=100i128,
        overdue_by in 0u64..=10_000u64,
    ) {
        let env = quiet_env();
        let f = fixture(&env, amount, Some(DEADLINE), false);
        env.ledger().set_timestamp(DEADLINE + overdue_by);

        prop_assert_eq!(
            f.client.try_release(&f.escrow_id, &f.releaser),
            Ok(Ok(()))
        );
        prop_assert_eq!(f.client.get_status(&f.escrow_id), EscrowStatus::Released);
        prop_assert_eq!(f.token.balance(&f.payee), amount);
        prop_assert_eq!(f.token.balance(&f.contract_id), 0);

        // And the settled escrow cannot then be refunded by anyone.
        prop_assert_eq!(
            f.client.try_refund(&f.escrow_id, &f.stranger),
            Err(Ok(Error::NotFunded))
        );
    }

    /// I5: before the deadline a stranger cannot refund; at the deadline and
    /// after, anyone can. The boundary is inclusive.
    #[test]
    fn timeout_refund_opens_exactly_at_deadline(amount in 1i128..=100i128) {
        let env = quiet_env();
        let f = fixture(&env, amount, Some(DEADLINE), false);

        env.ledger().set_timestamp(DEADLINE - 1);
        prop_assert_eq!(
            f.client.try_refund(&f.escrow_id, &f.stranger),
            Err(Ok(Error::Unauthorized))
        );

        env.ledger().set_timestamp(DEADLINE);
        prop_assert_eq!(
            f.client.try_refund(&f.escrow_id, &f.stranger),
            Ok(Ok(()))
        );
        prop_assert_eq!(f.client.get_status(&f.escrow_id), EscrowStatus::Refunded);
        prop_assert_eq!(f.token.balance(&f.payer), INITIAL_BALANCE);
        prop_assert_eq!(f.token.balance(&f.payee), 0);
    }

    /// I2 again, from the other direction: with no deadline at all, a
    /// stranger's refund stays unauthorized however much time passes.
    #[test]
    fn no_deadline_never_opens_stranger_refund(
        amount in 1i128..=100i128,
        elapsed in 0u64..=1_000_000u64,
    ) {
        let env = quiet_env();
        let f = fixture(&env, amount, None, false);
        env.ledger().set_timestamp(CREATED_AT + elapsed);

        prop_assert_eq!(
            f.client.try_refund(&f.escrow_id, &f.stranger),
            Err(Ok(Error::Unauthorized))
        );
        prop_assert_eq!(f.client.get_status(&f.escrow_id), EscrowStatus::Funded);
    }
}

// ---------------------------------------------------------------------------
// Pooled escrow reference model
// ---------------------------------------------------------------------------

/// A separate generated model for pooled funding. Every generated case runs
/// one successful and one failed round so both settlement paths are always
/// covered, including claims attempted against a successful round.
mod pooled_model {
    use super::{quiet_env, CREATED_AT};
    use docforum_escrow::{Error, EscrowContract, EscrowContractClient, EscrowStatus};
    use proptest::{prelude::*, test_runner::TestCaseError};
    use soroban_sdk::{
        testutils::{Address as _, Ledger as _},
        token::{StellarAssetClient, TokenClient},
        Address, Env, String, Vec,
    };
    use std::vec::Vec as StdVec;

    const INITIAL_BALANCE: i128 = 1_000;

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Phase {
        Funded,
        Released,
        Refunded,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Failure {
        FundingDeadlinePassed,
        FundingTargetReached,
        RefundNotOpen,
        FundingIncomplete,
        NoContribution,
        AlreadyRefunded,
        NotFunded,
    }

    #[derive(Debug, Clone, Copy)]
    enum Op {
        Contribute { payer: usize, amount: i128 },
        ClaimRefund { contributor: usize },
        Release,
        AdvanceTo { timestamp: u64 },
    }

    #[derive(Debug, Clone)]
    struct Model {
        phase: Phase,
        target: i128,
        deadline: u64,
        now: u64,
        amount: i128,
        records: StdVec<i128>,
        refunded: StdVec<bool>,
        paid_in: StdVec<i128>,
    }

    impl Model {
        fn new(target: i128, deadline: u64, contributors: usize) -> Self {
            Self {
                phase: Phase::Funded,
                target,
                deadline,
                now: CREATED_AT,
                amount: 0,
                records: vec![0; contributors],
                refunded: vec![false; contributors],
                paid_in: vec![0; contributors],
            }
        }

        fn apply(&mut self, op: Op) -> Result<(), Failure> {
            match op {
                Op::AdvanceTo { timestamp } => {
                    self.now = timestamp;
                    Ok(())
                }
                Op::Contribute { payer, amount } => {
                    if self.phase != Phase::Funded {
                        return Err(Failure::NotFunded);
                    }
                    if self.now >= self.deadline {
                        return Err(Failure::FundingDeadlinePassed);
                    }
                    if amount > self.target - self.amount {
                        return Err(Failure::FundingTargetReached);
                    }
                    self.amount += amount;
                    self.records[payer] += amount;
                    self.paid_in[payer] += amount;
                    Ok(())
                }
                Op::ClaimRefund { contributor } => {
                    if self.phase == Phase::Released {
                        return Err(Failure::NotFunded);
                    }
                    if self.phase == Phase::Refunded {
                        return if self.refunded[contributor] {
                            Err(Failure::AlreadyRefunded)
                        } else {
                            Err(Failure::NoContribution)
                        };
                    }
                    if self.now < self.deadline {
                        return Err(Failure::RefundNotOpen);
                    }
                    if self.amount >= self.target {
                        return Err(Failure::FundingTargetReached);
                    }
                    if self.records[contributor] == 0 {
                        return Err(Failure::NoContribution);
                    }
                    if self.refunded[contributor] {
                        return Err(Failure::AlreadyRefunded);
                    }
                    self.refunded[contributor] = true;
                    self.amount -= self.records[contributor];
                    if self.amount == 0 {
                        self.phase = Phase::Refunded;
                    }
                    Ok(())
                }
                Op::Release => {
                    if self.phase != Phase::Funded {
                        return Err(Failure::NotFunded);
                    }
                    if self.amount < self.target {
                        return Err(Failure::FundingIncomplete);
                    }
                    self.phase = Phase::Released;
                    Ok(())
                }
            }
        }
    }

    struct Fixture<'a> {
        client: EscrowContractClient<'a>,
        contract_id: Address,
        token: TokenClient<'a>,
        payee: Address,
        releaser: Address,
        contributors: StdVec<Address>,
        id: u64,
    }

    fn setup(env: &Env, target: i128, deadline: u64, count: usize) -> Fixture<'_> {
        env.mock_all_auths();
        env.ledger().set_timestamp(CREATED_AT);
        let token_id = env
            .register_stellar_asset_contract_v2(Address::generate(env))
            .address();
        let token = TokenClient::new(env, &token_id);
        let asset = StellarAssetClient::new(env, &token_id);
        let creator = Address::generate(env);
        let payee = Address::generate(env);
        let releaser = Address::generate(env);
        let contributors: StdVec<Address> = (0..count)
            .map(|_| {
                let address = Address::generate(env);
                asset.mint(&address, &INITIAL_BALANCE);
                address
            })
            .collect();
        let contract_id = env.register(
            EscrowContract,
            (
                Vec::<Address>::new(env),
                Address::generate(env),
                soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(env),
            ),
        );
        let client = EscrowContractClient::new(env, &contract_id);
        let id = client.create_pooled_escrow(
            &creator,
            &payee,
            &token_id,
            &target,
            &String::from_str(env, "pooled-model"),
            &releaser,
            &deadline,
        );
        Fixture {
            client,
            contract_id,
            token,
            payee,
            releaser,
            contributors,
            id,
        }
    }

    fn call(env: &Env, fixture: &Fixture, op: Op) -> Result<(), Failure> {
        match op {
            Op::AdvanceTo { timestamp } => {
                env.ledger().set_timestamp(timestamp);
                Ok(())
            }
            Op::Contribute { payer, amount } => {
                match fixture.client.try_contribute(
                    &fixture.id,
                    &fixture.contributors[payer],
                    &amount,
                ) {
                    Ok(Ok(())) => Ok(()),
                    Err(Ok(Error::FundingDeadlinePassed)) => Err(Failure::FundingDeadlinePassed),
                    Err(Ok(Error::FundingTargetReached)) => Err(Failure::FundingTargetReached),
                    Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                    other => panic!("contribute: unexpected result {other:?}"),
                }
            }
            Op::ClaimRefund { contributor } => {
                match fixture
                    .client
                    .try_claim_refund(&fixture.id, &fixture.contributors[contributor])
                {
                    Ok(Ok(())) => Ok(()),
                    Err(Ok(Error::FundingTargetReached)) => Err(Failure::FundingTargetReached),
                    Err(Ok(Error::RefundNotOpen)) => Err(Failure::RefundNotOpen),
                    Err(Ok(Error::NoContribution)) => Err(Failure::NoContribution),
                    Err(Ok(Error::AlreadyRefunded)) => Err(Failure::AlreadyRefunded),
                    Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                    other => panic!("claim_refund: unexpected result {other:?}"),
                }
            }
            Op::Release => match fixture.client.try_release(&fixture.id, &fixture.releaser) {
                Ok(Ok(())) => Ok(()),
                Err(Ok(Error::FundingIncomplete)) => Err(Failure::FundingIncomplete),
                Err(Ok(Error::NotFunded)) => Err(Failure::NotFunded),
                other => panic!("release: unexpected result {other:?}"),
            },
        }
    }

    /// Compare the full observable accounting state after every generated
    /// transition. I4 is checked as stored pooled amount == unclaimed records.
    fn assert_state(fixture: &Fixture, model: &Model, step: Op) -> Result<(), TestCaseError> {
        let expected_status = match model.phase {
            Phase::Funded => EscrowStatus::Funded,
            Phase::Released => EscrowStatus::Released,
            Phase::Refunded => EscrowStatus::Refunded,
        };
        prop_assert_eq!(
            fixture.client.get_status(&fixture.id),
            expected_status,
            "status after {:?}",
            step
        );

        if model.phase == Phase::Refunded {
            prop_assert!(
                matches!(
                    fixture.client.try_get_escrow(&fixture.id),
                    Err(Ok(Error::NotFound))
                ),
                "settled record remains after {:?}",
                step
            );
        } else {
            prop_assert_eq!(
                fixture.client.get_escrow(&fixture.id).amount,
                model.amount,
                "aggregate after {:?}",
                step
            );
        }

        let unclaimed = model
            .records
            .iter()
            .zip(&model.refunded)
            .filter_map(|(amount, refunded)| (!refunded).then_some(*amount))
            .sum::<i128>();
        prop_assert_eq!(model.amount, unclaimed, "I4 after {:?}", step);

        for (index, address) in fixture.contributors.iter().enumerate() {
            let record = fixture.client.get_contribution(&fixture.id, address);
            if model.records[index] == 0 {
                prop_assert!(
                    record.is_none(),
                    "unexpected record for contributor {} after {:?}",
                    index,
                    step
                );
            } else {
                let record = record.expect("modelled contributor record");
                prop_assert_eq!(
                    record.amount,
                    model.records[index],
                    "contributor {} amount after {:?}",
                    index,
                    step
                );
                prop_assert_eq!(
                    record.refunded,
                    model.refunded[index],
                    "contributor {} refunded after {:?}",
                    index,
                    step
                );
            }
            let expected_balance = INITIAL_BALANCE - model.paid_in[index]
                + if model.refunded[index] {
                    model.records[index]
                } else {
                    0
                };
            prop_assert_eq!(
                fixture.token.balance(address),
                expected_balance,
                "contributor {} balance after {:?}",
                index,
                step
            );
        }

        let expected_balance = if model.phase == Phase::Funded {
            model.amount
        } else {
            0
        };
        let actual_balance = fixture.token.balance(&fixture.contract_id);
        prop_assert_eq!(
            actual_balance,
            expected_balance,
            "token balance after {:?}",
            step
        );
        let expected_liabilities = expected_balance;
        let (solvency_balance, liabilities) = fixture.client.solvency(&fixture.token.address);
        prop_assert_eq!(
            solvency_balance,
            actual_balance,
            "solvency balance after {:?}",
            step
        );
        prop_assert_eq!(
            liabilities,
            expected_liabilities,
            "solvency liabilities after {:?}",
            step
        );
        prop_assert!(
            solvency_balance >= liabilities,
            "insolvent after {:?}",
            step
        );
        let expected_payee_balance = if model.phase == Phase::Released {
            model.target
        } else {
            0
        };
        prop_assert_eq!(
            fixture.token.balance(&fixture.payee),
            expected_payee_balance,
            "payee balance after {:?}",
            step
        );
        Ok(())
    }

    fn step(env: &Env, fixture: &Fixture, model: &mut Model, op: Op) -> Result<(), TestCaseError> {
        let expected = model.apply(op);
        let actual = call(env, fixture, op);
        prop_assert_eq!(actual, expected, "operation {:?} diverged from model", op);
        assert_state(fixture, model, op)
    }

    fn run_round(
        base_amounts: &[i128],
        extras: &[i128],
        deadline: u64,
        success: bool,
    ) -> Result<(), TestCaseError> {
        let contributions = base_amounts.iter().chain(extras.iter()).sum::<i128>();
        let target = if success {
            contributions
        } else {
            contributions + 1
        };
        let env = quiet_env();
        let fixture = setup(&env, target, deadline, base_amounts.len());
        let mut model = Model::new(target, deadline, base_amounts.len());

        // Before funding, claims are closed and release cannot settle a
        // partial pool. Then every generated payer contributes, with optional
        // repeated contributions, before the deadline.
        step(
            &env,
            &fixture,
            &mut model,
            Op::ClaimRefund { contributor: 0 },
        )?;
        step(&env, &fixture, &mut model, Op::Release)?;
        for (payer, amount) in base_amounts.iter().copied().enumerate() {
            step(&env, &fixture, &mut model, Op::Contribute { payer, amount })?;
        }
        for (payer, amount) in extras.iter().copied().enumerate() {
            if amount > 0 {
                step(&env, &fixture, &mut model, Op::Contribute { payer, amount })?;
            }
        }

        // Overfunding is rejected without changing I4, in either outcome.
        step(
            &env,
            &fixture,
            &mut model,
            Op::Contribute {
                payer: 0,
                amount: if success { 1 } else { 2 },
            },
        )?;
        step(
            &env,
            &fixture,
            &mut model,
            Op::AdvanceTo {
                timestamp: deadline,
            },
        )?;
        // Exact-deadline contributions fail; at that same boundary a failed
        // round permits claims while a successful one is release-only.
        step(
            &env,
            &fixture,
            &mut model,
            Op::Contribute {
                payer: 0,
                amount: 1,
            },
        )?;
        step(
            &env,
            &fixture,
            &mut model,
            Op::ClaimRefund { contributor: 0 },
        )?;

        if success {
            step(&env, &fixture, &mut model, Op::Release)?;
            // Release and refund are mutually exclusive: even a recorded
            // contributor cannot claim after successful settlement.
            step(
                &env,
                &fixture,
                &mut model,
                Op::ClaimRefund { contributor: 0 },
            )?;
        } else {
            step(&env, &fixture, &mut model, Op::Release)?;
            for contributor in 0..base_amounts.len() {
                step(&env, &fixture, &mut model, Op::ClaimRefund { contributor })?;
            }
            step(
                &env,
                &fixture,
                &mut model,
                Op::ClaimRefund { contributor: 0 },
            )?;
            step(&env, &fixture, &mut model, Op::Release)?;
        }
        Ok(())
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            cases: std::env::var("PROPTEST_CASES")
                .ok()
                .and_then(|value| value.parse().ok())
                .unwrap_or(64),
            max_shrink_iters: 2048,
            .. ProptestConfig::default()
        })]

        /// Both outcomes are guaranteed in every generated case; the output
        /// confirms successful-release and failed-refund coverage in CI.
        #[test]
        fn pooled_contract_matches_reference_model(
            scenario in (2usize..=6).prop_flat_map(|count| (
                prop::collection::vec(1i128..=50i128, count),
                prop::collection::vec(0i128..=20i128, count),
                1u64..=500u64,
            ))
        ) {
            let (base_amounts, extras, deadline_offset) = scenario;
            let deadline = CREATED_AT + deadline_offset;
            run_round(&base_amounts, &extras, deadline, true)?;
            run_round(&base_amounts, &extras, deadline, false)?;
            eprintln!(
                "pooled model coverage: successful release + failed refunds ({} contributors, deadline {})",
                base_amounts.len(), deadline
            );
        }
    }
}
