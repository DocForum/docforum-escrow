import {
  formatAmount,
  getTokenInfo,
  parseAmount,
  type TokenInfo,
  type TokenInfoSource,
} from "./amounts.js";
import type { AmountUnits } from "./cli-args.js";
import type { EscrowData } from "./generated/contract-client.js";
import type { CheckSolvencyResult } from "./solvency.js";

const BASE_INTEGER_PATTERN = /^\d+$/;

export interface CliAmountOptions {
  tokenInfoSource?: TokenInfoSource;
  warn?: (message: string) => void;
}

export interface ParseCliAmountOptions extends CliAmountOptions {
  units: AmountUnits;
  token?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseBaseInteger(rawAmount: string): bigint {
  if (rawAmount.includes(".")) {
    throw new Error(
      `Decimal amount ${JSON.stringify(rawAmount)} is not allowed with --units base; pass --units token to enter amounts in token units.`,
    );
  }
  if (!BASE_INTEGER_PATTERN.test(rawAmount)) {
    throw new Error(
      `Invalid base-unit amount ${JSON.stringify(rawAmount)}; expected a non-negative integer.`,
    );
  }
  return BigInt(rawAmount);
}

/**
 * Parse a CLI `--amount` string according to `--units base|token`.
 *
 * - `"base"` (default): accepts non-negative integer base units and rejects
 *   decimal input with a hint to pass `--units token`.
 * - `"token"`: fetches token decimals through `getTokenInfo` and parses with
 *   `parseAmount` (rejecting inputs that would be rounded). If token metadata
 *   cannot be read (e.g. non-SAC token), warns and falls back to base units.
 */
export async function parseCliAmount(
  rawAmount: string,
  options: ParseCliAmountOptions,
): Promise<bigint> {
  if (options.units === "base") {
    return parseBaseInteger(rawAmount);
  }

  const warn = options.warn ?? ((message: string) => console.error(message));
  if (!options.token) {
    throw new Error("Token address is required to parse amounts with --units token");
  }

  let info: TokenInfo;
  try {
    info = await getTokenInfo(options.token, options.tokenInfoSource);
  } catch (error) {
    warn(
      `Warning: could not read token metadata for ${options.token} (${errorMessage(error)}); falling back to base units.`,
    );
    if (rawAmount.includes(".")) {
      throw new Error(
        `Cannot parse decimal amount ${JSON.stringify(rawAmount)} because token metadata could not be read; pass raw base units with --units base.`,
      );
    }
    return parseBaseInteger(rawAmount);
  }

  return parseAmount(rawAmount, info.decimals);
}

async function resolveOptionalTokenInfo(
  token: string,
  cache: Map<string, TokenInfo | null>,
  options?: CliAmountOptions,
): Promise<TokenInfo | null> {
  if (cache.has(token)) {
    return cache.get(token) ?? null;
  }
  const warn = options?.warn ?? ((message: string) => console.error(message));
  try {
    const info = await getTokenInfo(token, options?.tokenInfoSource);
    cache.set(token, info);
    return info;
  } catch (error) {
    warn(
      `Warning: could not read token metadata for ${token} (${errorMessage(error)}); falling back to base units.`,
    );
    cache.set(token, null);
    return null;
  }
}

function formatWithOptionalInfo(amount: bigint, info: TokenInfo | null): string {
  const base = `${amount.toString()} base units`;
  if (!info) return base;
  return `${formatAmount(amount, info.decimals)} ${info.symbol} (${base})`;
}

/**
 * Format a base-unit `bigint` amount as `<formatted> <symbol> (<base> base units)`.
 * Falls back to `<base> base units` with a warning if token metadata lookup fails.
 */
export async function formatCliAmount(
  amount: bigint,
  token: string,
  options?: CliAmountOptions,
): Promise<string> {
  const cache = new Map<string, TokenInfo | null>();
  const info = await resolveOptionalTokenInfo(token, cache, options);
  return formatWithOptionalInfo(amount, info);
}

/** Format `show` text output with human-readable token amounts alongside base units. */
export async function formatShowText(
  escrow: EscrowData,
  options?: CliAmountOptions,
): Promise<string> {
  const formattedAmount = await formatCliAmount(escrow.amount, escrow.token, options);
  const lines = [
    `status: ${escrow.status.tag}`,
    `payer: ${escrow.payer}`,
    `payee: ${escrow.payee}`,
    `token: ${escrow.token}`,
    `amount: ${formattedAmount}`,
    `condition_ref: ${escrow.condition_ref}`,
    `releasers: ${escrow.releasers.join(", ")}`,
    `threshold: ${escrow.threshold}`,
    `refund_to: ${escrow.refund_to}`,
    `requires_acceptance: ${escrow.requires_acceptance}`,
    `notify_payee: ${escrow.notify_payee}`,
  ];
  if (escrow.refund_after !== undefined) lines.push(`refund_after: ${escrow.refund_after.toString()}`);
  if (escrow.release_not_before !== undefined) {
    lines.push(`release_not_before: ${escrow.release_not_before.toString()}`);
  }
  if (escrow.accepted_at !== undefined) lines.push(`accepted_at: ${escrow.accepted_at.toString()}`);
  if (escrow.fee_recipient !== undefined) lines.push(`fee_recipient: ${escrow.fee_recipient}`);
  if (escrow.fee_bps !== undefined) lines.push(`fee_bps: ${escrow.fee_bps}`);
  return lines.join("\n");
}

/** Format `check-solvency` text output with human-readable token amounts alongside base units. */
export async function formatSolvencyText(
  report: CheckSolvencyResult,
  options?: CliAmountOptions,
): Promise<string> {
  const cache = new Map<string, TokenInfo | null>();
  const lines = [
    `contract: ${report.contractId}`,
    `solvent: ${report.solvent ? "yes" : "no"}`,
  ];
  for (const entry of report.tokens) {
    const info = await resolveOptionalTokenInfo(entry.token, cache, options);
    lines.push(
      `token ${entry.token} (${entry.source}, ${entry.solvent ? "solvent" : "SHORTFALL"}): ` +
        `balance=${formatWithOptionalInfo(entry.balance, info)}, ` +
        `liabilities=${formatWithOptionalInfo(entry.liabilities, info)}`,
    );
  }
  for (const entry of report.shortfalls) {
    const info = await resolveOptionalTokenInfo(entry.token, cache, options);
    lines.push(`shortfall ${entry.token}: ${formatWithOptionalInfo(entry.shortfall, info)}`);
  }
  return lines.join("\n");
}
