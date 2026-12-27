import { StrKey } from "@stellar/stellar-sdk";
import { MAX_CONDITION_REF_LENGTH } from "../../sdk/src/escrow-types.js";

export type Mode = "create" | "release" | "refund" | "show" | "status";

/** Every mode the action accepts, in the order the docs list them. */
export const MODES: readonly Mode[] = ["create", "release", "refund", "show", "status"];

/** Modes that only read the contract: no signer, and only `contract-id` and `escrow-id`. */
export const READ_ONLY_MODES: readonly Mode[] = ["show", "status"];

export interface ActionInputs {
  mode: Mode;
  contractId: string;
  signerSecret?: string;
  payee?: string;
  token?: string;
  amount?: bigint;
  conditionRef?: string;
  releaser?: string;
  refundAfter?: bigint;
  escrowId?: bigint;
  /** show mode: also put the (possibly internal) condition-ref in the job summary. */
  summaryConditionRef: boolean;
  rpcUrl: string;
  networkPassphrase: string;
}

export const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
export const MAINNET_NETWORK_PASSPHRASE = "Public Global Stellar Network ; September 2015";

type RawInputs = Record<string, string | undefined>;

function required(raw: RawInputs, name: string): string {
  const value = raw[name]?.trim();
  if (!value) throw new Error(`Missing required input: ${name}`);
  return value;
}

function optional(raw: RawInputs, name: string): string | undefined {
  const value = raw[name]?.trim();
  return value || undefined;
}

function bigintInput(raw: RawInputs, name: string, positive = false): bigint | undefined {
  const value = optional(raw, name);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a non-negative integer`);
  const parsed = BigInt(value);
  if (positive && parsed <= 0n) throw new Error(`${name} must be greater than zero`);
  return parsed;
}

function booleanInput(raw: RawInputs, name: string): boolean {
  const value = optional(raw, name)?.toLowerCase();
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`${name} must be "true" or "false"`);
}

// Error messages below name the input and never echo its value: a signer
// secret pasted into the wrong field must not end up in the workflow log.
function contractAddress(value: string, name: string): string {
  if (!StrKey.isValidContract(value)) throw new Error(`${name} must be a contract address (a C... strkey)`);
  return value;
}

function accountOrContractAddress(value: string, name: string): string {
  if (!StrKey.isValidEd25519PublicKey(value) && !StrKey.isValidContract(value)) {
    throw new Error(`${name} must be an account or contract address (a G... or C... strkey)`);
  }
  return value;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * Parses and validates the action inputs without touching the network, so a
 * typo fails here with the input's name instead of as an opaque XDR or
 * simulation error later. `nowSeconds` is injectable for tests.
 */
export function parseInputs(raw: RawInputs, nowSeconds: number = Math.floor(Date.now() / 1000)): ActionInputs {
  const mode = required(raw, "mode").toLowerCase();
  if (!(MODES as readonly string[]).includes(mode)) {
    throw new Error(`mode must be one of: ${MODES.join(", ")}`);
  }
  const result: ActionInputs = {
    mode: mode as Mode,
    contractId: required(raw, "contract-id"),
    signerSecret: optional(raw, "signer-secret"),
    payee: optional(raw, "payee"),
    token: optional(raw, "token"),
    amount: bigintInput(raw, "amount", true),
    conditionRef: optional(raw, "condition-ref"),
    releaser: optional(raw, "releaser"),
    refundAfter: bigintInput(raw, "refund-after"),
    escrowId: bigintInput(raw, "escrow-id"),
    summaryConditionRef: booleanInput(raw, "summary-condition-ref"),
    rpcUrl: optional(raw, "rpc-url") ?? TESTNET_RPC_URL,
    networkPassphrase: optional(raw, "network-passphrase") ?? TESTNET_NETWORK_PASSPHRASE,
  };
  if (result.networkPassphrase === MAINNET_NETWORK_PASSPHRASE) {
    throw new Error("Mainnet is not supported by this action; use Stellar testnet");
  }
  contractAddress(result.contractId, "contract-id");
  if (mode === "create") {
    for (const name of ["payee", "token", "condition-ref", "amount"] as const) {
      if (name === "amount" ? result.amount === undefined : !result[name === "condition-ref" ? "conditionRef" : name]) {
        throw new Error(`Missing required input for create mode: ${name}`);
      }
    }
    if (!result.signerSecret) throw new Error("Missing required input for create mode: signer-secret");
    contractAddress(result.token!, "token");
    accountOrContractAddress(result.payee!, "payee");
    if (result.releaser !== undefined) accountOrContractAddress(result.releaser, "releaser");
    if (result.payee === result.contractId) throw new Error("payee must not be the escrow contract itself (contract-id)");
    if (utf8Bytes(result.conditionRef!) > MAX_CONDITION_REF_LENGTH) {
      throw new Error(`condition-ref must be at most ${MAX_CONDITION_REF_LENGTH} bytes (UTF-8)`);
    }
    // Wall clock only: the contract compares against the ledger time, which
    // is what actually decides, so a value that passes here can still be
    // rejected with InvalidRefundAfter if it is within a ledger or two of now.
    if (result.refundAfter !== undefined && result.refundAfter <= BigInt(nowSeconds)) {
      throw new Error("refund-after must be a future Unix timestamp (in seconds); the ledger time decides at submission");
    }
  } else if (!READ_ONLY_MODES.includes(mode as Mode)) {
    if (!result.signerSecret) throw new Error(`Missing required input for ${mode} mode: signer-secret`);
    if (result.escrowId === undefined) throw new Error(`Missing required input for ${mode} mode: escrow-id`);
  } else if (result.escrowId === undefined) {
    throw new Error(`Missing required input for ${mode} mode: escrow-id`);
  }
  return result;
}
