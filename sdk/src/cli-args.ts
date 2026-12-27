import {
  KNOWN_DEPLOYMENTS,
  UnknownDeploymentError,
  knownNetworkConfig,
  type DeploymentsDocument,
} from "./deployments.js";
import { MAINNET_NETWORK_PASSPHRASE, networks } from "./networks.js";

export type OutputFormat = "text" | "json" | "prometheus";
export type AmountUnits = "base" | "token";

export interface Options {
  command?: string;
  values: Record<string, string>;
  flags: Set<string>;
}

export type ContractIdSource = "flag" | "record" | "env";

export interface ResolvedNetworkConfig {
  contractId: string;
  contractIdSource: ContractIdSource;
  rpcUrl: string;
  networkPassphrase: string;
  network?: string;
}

const TESTNET_RPC = networks.testnet.rpcUrl;
const TESTNET_PASSPHRASE = networks.testnet.networkPassphrase;
const MAINNET_RPC = "https://soroban.stellar.org";
const VALID_NETWORKS = Object.keys(networks);

const FLAG_OPTIONS = new Set(["help", "json", "dry-run", "yes", "allow-mainnet", "from-events", "version"]);
const VALUE_OPTIONS = new Set([
  "network", "contract-id", "rpc-url", "network-passphrase", "signer-file", "signer-env",
  "payee", "token", "tokens", "amount", "units", "condition-ref", "releaser", "refund-after",
  "escrow-id", "from-ledger", "start-ledger", "limit", "format",
]);

/** Resolve `--format text|json|prometheus`, treating `--json` as an alias for `--format json`. */
export function parseOutputFormat(options: Options): OutputFormat {
  const raw = options.values.format;
  const hasJsonFlag = options.flags.has("json");
  if (raw === undefined) return hasJsonFlag ? "json" : "text";
  if (raw !== "text" && raw !== "json" && raw !== "prometheus") {
    throw new Error(`Invalid --format value ${JSON.stringify(raw)}; expected "text", "json", or "prometheus"`);
  }
  if (hasJsonFlag && raw !== "json") {
    throw new Error(`Cannot combine --json with --format ${raw}`);
  }
  return raw;
}

/** Validate the `--units` CLI option (defaults to `"base"`). */
export function parseUnitsOption(raw?: string): AmountUnits {
  if (raw === undefined) return "base";
  if (raw === "base" || raw === "token") return raw;
  throw new Error(`Invalid --units value ${JSON.stringify(raw)}; expected "base" or "token"`);
}

/** Parse long options. Secrets are never accepted as option values. */
export function parseArgs(args: string[]): Options {
  const command = args[0]?.startsWith("--") ? undefined : args[0];
  const rest = command ? args.slice(1) : args;
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const [rawName, inline] = arg.slice(2).split("=", 2);
    if (rawName === "secret" || rawName === "secret-key" || rawName === "signer-secret") throw new Error("Secrets cannot be supplied as command-line arguments");
    if (FLAG_OPTIONS.has(rawName!)) {
      if (inline !== undefined) throw new Error(`--${rawName} does not take a value`);
      flags.add(rawName!);
      continue;
    }
    if (!VALUE_OPTIONS.has(rawName!)) throw new Error(`Unknown option --${rawName}`);
    const value = inline ?? rest[++index];
    if (!value || value.startsWith("--")) throw new Error(`Option --${rawName} requires a value`);
    if (/^S[A-Z2-7]{55}$/.test(value)) throw new Error("Secret keys cannot be supplied as command-line arguments");
    values[rawName!] = value;
  }
  return { command, values, flags };
}

/**
 * Resolve contractId, rpcUrl, and networkPassphrase from `--network` presets,
 * the bundled deployment record (latest verified deployment), `DOCFORUM_LOCAL_*`
 * environment variables, and explicit CLI flag overrides.
 */
export function resolveNetworkConfig(
  options: Options,
  env: Record<string, string | undefined> = process.env,
  deployments: DeploymentsDocument = KNOWN_DEPLOYMENTS,
): ResolvedNetworkConfig {
  const network = options.values.network;
  const flagContractId = options.values["contract-id"];
  const flagRpcUrl = options.values["rpc-url"];
  const flagPassphrase = options.values["network-passphrase"];
  const allowMainnet = options.flags.has("allow-mainnet");

  let contractId: string | undefined;
  let contractIdSource: ContractIdSource | undefined;
  let rpcUrl: string;
  let networkPassphrase: string;

  if (network === "mainnet" || network === "public" || network === "pubnet") {
    if (!allowMainnet) {
      throw new Error("Mainnet is disabled; pass --allow-mainnet to explicitly enable it");
    }
    if (!flagContractId) {
      throw new Error(
        "No mainnet deployment record exists; pass --contract-id explicitly",
      );
    }
    contractId = flagContractId;
    contractIdSource = "flag";
    rpcUrl = flagRpcUrl ?? MAINNET_RPC;
    networkPassphrase = flagPassphrase ?? MAINNET_NETWORK_PASSPHRASE;
  } else if (network === "local") {
    rpcUrl = flagRpcUrl ?? env.DOCFORUM_LOCAL_RPC_URL ?? networks.local.rpcUrl;
    networkPassphrase =
      flagPassphrase ?? env.DOCFORUM_LOCAL_NETWORK_PASSPHRASE ?? networks.local.networkPassphrase;
    if (flagContractId) {
      contractId = flagContractId;
      contractIdSource = "flag";
    } else if (env.DOCFORUM_LOCAL_CONTRACT_ID) {
      contractId = env.DOCFORUM_LOCAL_CONTRACT_ID;
      contractIdSource = "env";
    } else {
      throw new Error(
        "Missing required option --contract-id (or set DOCFORUM_LOCAL_CONTRACT_ID for --network local)",
      );
    }
  } else if (network !== undefined) {
    if (!Object.prototype.hasOwnProperty.call(networks, network)) {
      throw new Error(
        `Unknown network "${network}". Valid networks: ${VALID_NETWORKS.join(", ")}`,
      );
    }
    const preset = networks[network as keyof typeof networks];
    let recordConfig: { contractId: string; rpcUrl: string; networkPassphrase: string } | undefined;
    try {
      recordConfig = knownNetworkConfig(network, deployments);
    } catch (err) {
      if (!(err instanceof UnknownDeploymentError)) throw err;
    }

    rpcUrl = flagRpcUrl ?? recordConfig?.rpcUrl ?? preset.rpcUrl;
    networkPassphrase =
      flagPassphrase ?? recordConfig?.networkPassphrase ?? preset.networkPassphrase;

    if (flagContractId) {
      contractId = flagContractId;
      contractIdSource = "flag";
    } else if (recordConfig) {
      contractId = recordConfig.contractId;
      contractIdSource = "record";
    } else {
      throw new Error(
        `No verified deployment record for network "${network}"; pass --contract-id explicitly`,
      );
    }
  } else {
    if (!flagContractId) {
      throw new Error("Missing required option --contract-id");
    }
    contractId = flagContractId;
    contractIdSource = "flag";
    rpcUrl = flagRpcUrl ?? TESTNET_RPC;
    const rpcHost = new URL(rpcUrl).hostname.toLowerCase();
    const mainnetRpc = rpcHost === "soroban.stellar.org" || /mainnet|pubnet/.test(rpcHost);
    networkPassphrase = flagPassphrase ?? (mainnetRpc ? MAINNET_NETWORK_PASSPHRASE : TESTNET_PASSPHRASE);
  }

  const rpcHost = new URL(rpcUrl).hostname.toLowerCase();
  const mainnetRpc = rpcHost === "soroban.stellar.org" || /mainnet|pubnet/.test(rpcHost);
  if ((mainnetRpc || networkPassphrase === MAINNET_NETWORK_PASSPHRASE) && !allowMainnet) {
    throw new Error("Mainnet is disabled; pass --allow-mainnet to explicitly enable it");
  }

  return {
    contractId,
    contractIdSource,
    rpcUrl,
    networkPassphrase,
    ...(network ? { network } : {}),
  };
}
