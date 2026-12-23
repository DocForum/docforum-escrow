// Network configuration shared by the live SDK integration suite (issue #92).
//
// By default the suite runs against Stellar testnet, so `npm run test:integration`
// keeps its existing behavior. To run the same tests against a local quickstart,
// set SDK_INTEGRATION_NETWORK=local and the variables exported by
// `scripts/deploy-local-integration.sh` (STELLAR_RPC_URL,
// STELLAR_NETWORK_PASSPHRASE, ESCROW_CONTRACT_ID, ESCROW_TOKEN_ID and
// FRIENDBOT_URL). See CONTRIBUTING.md ("local quickstart").
import { EscrowClient, knownContractId, type EscrowClientConfig } from "../src/index.js";

/** The testnet native XLM Stellar Asset Contract used by the recorded deployment. */
const TESTNET_NATIVE_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

/**
 * Local mode is explicit (`SDK_INTEGRATION_NETWORK=local`) or inferred when a
 * local deploy script's ESCROW_CONTRACT_ID is set without a testnet override.
 */
export const IS_LOCAL =
  process.env.SDK_INTEGRATION_NETWORK === "local" ||
  (process.env.ESCROW_CONTRACT_ID !== undefined && process.env.TESTNET_CONTRACT_ID === undefined);

/** Soroban RPC endpoint for the integration run. */
export const RPC_URL =
  process.env.STELLAR_RPC_URL ??
  (IS_LOCAL ? "http://localhost:8000/rpc" : "https://soroban-testnet.stellar.org");

/** Network passphrase for the integration run. */
export const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE ??
  (IS_LOCAL ? "Standalone Network ; February 2017" : "Test SDF Network ; September 2015");

/** Plain-HTTP RPC is allowed only for a local quickstart. */
export const ALLOW_HTTP = IS_LOCAL || RPC_URL.startsWith("http://");

/** Friendbot endpoint used to fund fresh keypairs per run. */
export const FRIENDBOT_URL =
  process.env.FRIENDBOT_URL ?? (IS_LOCAL ? "http://localhost:8000/friendbot" : "https://friendbot.stellar.org");

/** Escrow contract id under test (local deploy script or recorded testnet id). */
export const CONTRACT_ID =
  process.env.ESCROW_CONTRACT_ID ?? process.env.TESTNET_CONTRACT_ID ?? knownContractId("testnet");

/** Token contract used for escrow amounts (local native SAC or testnet native XLM). */
export const TOKEN_ID = process.env.ESCROW_TOKEN_ID ?? TESTNET_NATIVE_XLM_SAC;

/** Builds an EscrowClient bound to the integration run's network. */
export function integrationClient(overrides: Partial<EscrowClientConfig> = {}): EscrowClient {
  return new EscrowClient({
    contractId: CONTRACT_ID,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    allowHttp: ALLOW_HTTP,
    ...overrides,
  });
}
