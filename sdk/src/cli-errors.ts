import { ContractError, contractErrorName, toEscrowError } from "./errors.js";

/** CLI commands that amend an escrow's lifecycle. */
export type LifecycleCommand = "accept" | "cancel" | "top-up";

const MESSAGES: Record<string, Record<LifecycleCommand | "*", string>> = {
  AlreadyAccepted: {
    accept: "The payee has already accepted this escrow.",
    cancel: "The payee has already accepted this escrow, so the payer can no longer cancel it.",
    "top-up": "The payee has already accepted this escrow.",
    "*": "The payee has already accepted this escrow.",
  },
  AcceptanceNotConfigured: {
    accept: "This escrow was created without an acceptance gate, so there is nothing to accept.",
    cancel: "This escrow has no acceptance gate, so it cannot be cancelled; use refund instead.",
    "top-up": "This escrow has no acceptance gate.",
    "*": "This escrow has no acceptance gate.",
  },
  NotFunded: {
    accept: "The escrow is not in the Funded state (it may already be released, refunded or cancelled), so it cannot be accepted.",
    cancel: "The escrow is not in the Funded state (it may already be released, refunded or cancelled), so it cannot be cancelled.",
    "top-up": "The escrow is not in the Funded state (it may already be released, refunded or cancelled), so it cannot be topped up.",
    "*": "The escrow is not in the Funded state.",
  },
  Paused: {
    accept: "The contract is paused.",
    cancel: "The contract is paused.",
    "top-up": "The contract is paused. top-up is a deposit path and is blocked while paused; try again after the contract is unpaused.",
    "*": "The contract is paused.",
  },
  Unauthorized: {
    accept: "The signer is not this escrow's payee. accept must be signed by the payee.",
    cancel: "The signer is not this escrow's payer. cancel must be signed by the payer.",
    "top-up": "The signer is not this escrow's payer. top-up must be signed by the payer.",
    "*": "The signer is not authorised for this escrow.",
  },
  NotFound: {
    accept: "No escrow with that --escrow-id exists on this contract.",
    cancel: "No escrow with that --escrow-id exists on this contract.",
    "top-up": "No escrow with that --escrow-id exists on this contract.",
    "*": "No escrow with that --escrow-id exists on this contract.",
  },
  InvalidAmount: {
    accept: "Invalid amount.",
    cancel: "Invalid amount.",
    "top-up": "Invalid --amount: it must be a positive number of raw token units.",
    "*": "Invalid amount.",
  },
};

/** Name of the contract error carried by `error`, matched by code (`#20`) or by name, or `undefined`. */
export function contractErrorNameOf(error: unknown): string | undefined {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error
    : typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : String(error);
  const typed = toEscrowError(error instanceof Error ? error : new Error(text));
  if (typed instanceof ContractError) {
    const name = contractErrorName(typed.code);
    if (name) return name;
  }
  return Object.keys(MESSAGES).find((name) => new RegExp(`\\b${name}\\b`).test(text));
}

/** Turn a failure of a lifecycle command into a clear one-line message; unknown failures pass through. */
export function describeLifecycleError(command: LifecycleCommand, error: unknown): string {
  const name = contractErrorNameOf(error);
  const message = name ? MESSAGES[name]?.[command] : undefined;
  if (message) return `${command} failed (${name}): ${message}`;
  return error instanceof Error ? error.message : String(error);
}

/** Parse `--amount` for `top-up` as a positive integer of raw token units. */
export function parsePositiveAmount(raw: string): bigint {
  if (!/^\d+$/.test(raw)) throw new Error("Invalid --amount: it must be a positive whole number of raw token units");
  const amount = BigInt(raw);
  if (amount <= 0n) throw new Error("Invalid --amount: it must be a positive whole number of raw token units");
  return amount;
}
