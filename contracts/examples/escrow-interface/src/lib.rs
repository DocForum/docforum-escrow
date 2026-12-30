#![no_std]

use docforum_escrow_interface::EscrowClient;
use soroban_sdk::{contract, contractimpl, vec, Address, Env, String};

/// A minimal example of a contract using the published escrow interface.
#[contract]
pub struct EscrowInterfaceExample;

#[contractimpl]
impl EscrowInterfaceExample {
    /// Creates an escrow and immediately releases it through a nested call.
    ///
    /// The caller authorizes the outer invocation. The same address is used
    /// as payer and releaser so the nested escrow calls inherit that auth.
    pub fn create_and_release(
        env: Env,
        escrow: Address,
        caller: Address,
        payee: Address,
        token: Address,
        amount: i128,
        condition_ref: String,
    ) -> u64 {
        caller.require_auth();
        let client = EscrowClient::new(&env, &escrow);
        let escrow_id = client.create_escrow(
            &caller,
            &payee,
            &token,
            &amount,
            &condition_ref,
            &caller,
            &None,
            &false,
            &None,
            &None,
            &None,
        );
        client.release(&escrow_id, &caller);
        escrow_id
    }

    /// Reads the escrow contract's version through the interface.
    pub fn check_version(env: Env, escrow: Address) -> String {
        EscrowClient::new(&env, &escrow).version()
    }

    /// Reads an escrow's amount through the batch query. `None` means the id
    /// is unknown or already settled.
    pub fn escrow_amount(env: Env, escrow: Address, escrow_id: u64) -> Option<i128> {
        EscrowClient::new(&env, &escrow)
            .get_escrows(&vec![&env, escrow_id])
            .get(0)
            .flatten()
            .map(|data| data.amount)
    }

    /// Adds funds to an escrow the payer opened earlier.
    pub fn top_up_funds(env: Env, escrow: Address, escrow_id: u64, payer: Address, amount: i128) {
        payer.require_auth();
        EscrowClient::new(&env, &escrow).top_up(&escrow_id, &payer, &amount);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use docforum_escrow::{EscrowContract, EscrowContractClient, EscrowStatus};
    use soroban_sdk::{testutils::Address as _, token::StellarAssetClient, Address, Vec};

    #[test]
    fn nested_interface_call_creates_and_releases() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        let token_client = StellarAssetClient::new(&env, &token.address());
        let caller = Address::generate(&env);
        let payee = Address::generate(&env);
        token_client.mint(&caller, &100);

        let escrow = env.register(
            EscrowContract,
            (
                Vec::<Address>::new(&env),
                Address::generate(&env),
                soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
            ),
        );
        let example = env.register(EscrowInterfaceExample, ());
        let example_client = EscrowInterfaceExampleClient::new(&env, &example);

        let escrow_id = example_client.create_and_release(
            &escrow,
            &caller,
            &payee,
            &token.address(),
            &100,
            &String::from_str(&env, "interface-example"),
        );

        let escrow_client = EscrowContractClient::new(&env, &escrow);
        assert_eq!(escrow_client.get_status(&escrow_id), EscrowStatus::Released);
        assert_eq!(token_client.balance(&payee), 100);
    }

    #[test]
    fn interface_calls_version_get_escrows_and_top_up() {
        let env = Env::default();
        env.mock_all_auths();

        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        let token_client = StellarAssetClient::new(&env, &token.address());
        let payer = Address::generate(&env);
        let payee = Address::generate(&env);
        let releaser = Address::generate(&env);
        token_client.mint(&payer, &110);

        let escrow = env.register(
            EscrowContract,
            (
                Vec::<Address>::new(&env),
                Address::generate(&env),
                soroban_sdk::Vec::<docforum_escrow::TokenCap>::new(&env),
            ),
        );
        let example = env.register(EscrowInterfaceExample, ());
        let example_client = EscrowInterfaceExampleClient::new(&env, &example);
        let interface = EscrowClient::new(&env, &escrow);

        assert_eq!(
            example_client.check_version(&escrow),
            EscrowContractClient::new(&env, &escrow).version()
        );
        assert!(!interface.is_paused());
        assert!(interface.get_allowed_tokens().is_empty());
        assert_eq!(interface.next_escrow_id(), 0);

        let condition_ref = String::from_str(&env, "interface-top-up");
        let escrow_id = interface.create_escrow(
            &payer,
            &payee,
            &token.address(),
            &100,
            &condition_ref,
            &releaser,
            &None,
            &false,
            &None,
            &None,
            &None,
        );
        assert_eq!(interface.next_escrow_id(), escrow_id + 1);
        assert_eq!(interface.get_unique_escrow(&payer, &condition_ref), None);
        assert_eq!(example_client.escrow_amount(&escrow, &escrow_id), Some(100));

        example_client.top_up_funds(&escrow, &escrow_id, &payer, &10);
        assert_eq!(example_client.escrow_amount(&escrow, &escrow_id), Some(110));
        assert_eq!(interface.solvency(&token.address()), (110, 110));

        interface.release_with_approvals(&escrow_id, &vec![&env, releaser]);
        assert_eq!(token_client.balance(&payee), 110);
        // Settled escrows are reclaimed, so the batch query no longer has them.
        assert_eq!(example_client.escrow_amount(&escrow, &escrow_id), None);
    }
}
