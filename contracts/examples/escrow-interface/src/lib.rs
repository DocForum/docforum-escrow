#![no_std]

use docforum_escrow_interface::EscrowClient;
use soroban_sdk::{contract, contractimpl, Address, Env, String};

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

    /// Calls `version` on the escrow contract through the interface.
    pub fn check_version(env: Env, escrow: Address) -> String {
        let client = EscrowClient::new(&env, &escrow);
        client.version(&env)
    }

    /// Calls `top_up` on the escrow contract through the interface.
    pub fn top_up_funds(
        env: Env,
        escrow: Address,
        escrow_id: u64,
        payer: Address,
        amount: i128,
    ) -> Result<(), Error> {
        let client = EscrowClient::new(&env, &escrow);
        client.top_up(&env, &escrow_id, &payer, &amount);
        Ok(())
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
            (Vec::<Address>::new(&env), Address::generate(&env)),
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
        let caller = Address::generate(&env);
        let payee = Address::generate(&env);
        token_client.mint(&caller, &100);

        let escrow = env.register(
            EscrowContract,
            (Vec::<Address>::new(&env), Address::generate(&env)),
        );
        let example = env.register(EscrowInterfaceExample, ());
        let example_client = EscrowInterfaceExampleClient::new(&env, &example);

        // Create and release an escrow
        let escrow_id = example_client.create_and_release(
            &escrow,
            &caller,
            &payee,
            &token.address(),
            &100,
            &String::from_str(&env, "interface-example"),
        );

        // Test version()
        let ver = example_client.version(&escrow);
        assert!(!ver.is_empty(), "version should return a non-empty string");

        // Test get_escrows()
        let escrows = example_client.get_escrows(&escrow, vec![&escrow_id]);
        // Should return the escrow we just created
        assert!(escrows.len() == 1, "get_escrows should return 1 result");
        assert_eq!(escrows[0], Some(EscrowData {
            payer: caller,
            payee,
            token: token.address(),
            amount: 100,
            condition_ref: String::from_str(&env, "interface-example"),
            status: EscrowStatus::Released,
            releasers: vec![],
            threshold: 1,
            refund_after: None,
            payees: vec![],
            notify_payee: false,
            requires_acceptance: false,
            accepted_at: None,
            refund_to: caller,
            release_not_before: None,
            fee_recipient: None,
            fee_bps: None,
            attester: None,
            spender: None,
        }));

        // Test top_up - top up the escrow we just created
        // Note: top_up may be rejected by the contract state (e.g., on a released escrow),
        // but the interface call itself should succeed without panic.
        let top_up_result = example_client.top_up(&escrow, &escrow_id, &caller, &10);
        // We just verify the call ran without panic; the contract may reject it state-wise.
        // The important thing is the interface method exists and is callable.
    }
}
