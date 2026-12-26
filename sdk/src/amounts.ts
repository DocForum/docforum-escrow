// Token-aware amount helpers (issue #81, Phase E6).
//
// Escrow amounts are raw `bigint` values in the token's smallest unit, and the
// decimals of a SEP-41 token are not guaranteed to be 7 — XLM and most Stellar
// assets are, arbitrary tokens are not. Converting by hand is how callers end
// up paying 10x or 0.1x the intended amount, so everything here is strict: no
// floats, no exponent notation, no thousands separators, no negatives, and more
// fractional digits than the token supports is rejected instead of rounded.
//
// No network access happens at import time; the default token-info source only
// touches RPC when `getTokenInfo` is awaited.
import {
  Account,
  BASE_FEE,
  Contract,
  StrKey,
  TransactionBuilder,
  scValToNative,
} from "@stellar/stellar-sdk";
import { Api, Server as RpcServer } from "@stellar/stellar-sdk/rpc";
import { NULL_ACCOUNT } from "@stellar/stellar-sdk/contract";

/** Default Soroban testnet RPC, matching `EscrowClient`'s default. */
const TESTNET_RPC_URL = "https://soroban-testnet.stellar.org";
const TESTNET_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";

/**
 * Largest supported decimal count. 38 keeps every token amount inside the
 * contract's `i128` range (which tops out just under 1.7e38) while still
 * rejecting nonsense values such as `255` from a misbehaving contract.
 */
export const MAX_TOKEN_DECIMALS = 38;

/** Thrown for any rejected amount, decimal count or token address. */
export class AmountError extends Error {
  readonly name = "AmountError";
  constructor(message: string) {
    super(message);
  }
}

/** The name used in the SDK documentation; kept as an alias for compatibility. */
export { AmountError as InvalidAmountError };

/** `decimals`, `symbol` and `name` as reported by a SEP-41 token contract. */
export interface TokenInfo {
  decimals: number;
  symbol: string;
  name: string;
}

/**
 * Where `getTokenInfo` reads token metadata from. `EscrowClient.getTokenInfo`
 * and the default `getTokenInfo(token)` call use an RPC-backed source; tests
 * inject their own so no network is needed.
 */
export interface TokenInfoSource {
  /** Read `decimals`, `symbol` and `name` for the SEP-41 token at `address`. */
  getTokenInfo(address: string): Promise<TokenInfo>;
}

function assertDecimals(decimals: number): number {
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > MAX_TOKEN_DECIMALS) {
    throw new AmountError(
      `decimals must be an integer between 0 and ${MAX_TOKEN_DECIMALS}, got ${String(decimals)}.`,
    );
  }
  return decimals;
}

function assertContractAddress(token: string): string {
  if (typeof token !== "string" || !StrKey.isValidContract(token)) {
    throw new AmountError(`token must be a valid contract address (C...), got ${JSON.stringify(token)}.`);
  }
  return token;
}

// Digits, with at most one `.`. A trailing dot (`0.`) and a bare `.` are not
// amounts; a leading dot (`.5`) is, and is normalised to `0.5`.
const AMOUNT_PATTERN = /^(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Converts a decimal string such as `"12.5"` into the token's smallest unit
 * (`125000000n` for 7 decimals). Throws `AmountError` on anything that is not a
 * plain non-negative decimal with at most `decimals` fractional digits.
 */
export function parseAmount(value: string, decimals: number): bigint {
  const scale = assertDecimals(decimals);
  if (typeof value !== "string") {
    throw new AmountError(`amount must be a string, got ${typeof value}.`);
  }
  if (!AMOUNT_PATTERN.test(value)) {
    throw new AmountError(
      `amount ${JSON.stringify(value)} is not a plain decimal number; floats, exponents, thousands separators, signs and whitespace are rejected.`,
    );
  }

  const [whole = "", fraction = ""] = value.split(".");
  if (fraction.length > scale) {
    throw new AmountError(
      `amount ${JSON.stringify(value)} has ${fraction.length} fractional digits, but the token supports ${scale}; it would be rounded.`,
    );
  }

  const integerPart = whole === "" ? "0" : whole;
  const fractionPart = fraction.padEnd(scale, "0");
  return BigInt(`${integerPart}${fractionPart}`);
}

/**
 * Converts a raw `bigint` amount into a normalised decimal string: no trailing
 * fractional zeros, no leading zeros, and no fractional part when it is zero.
 */
export function formatAmount(value: bigint, decimals: number): string {
  const scale = assertDecimals(decimals);
  if (typeof value !== "bigint") {
    throw new AmountError(`amount must be a bigint, got ${typeof value}.`);
  }
  if (value < 0n) {
    throw new AmountError(`amount must not be negative, got ${value.toString()}.`);
  }

  const digits = value.toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, "");
  return fraction.length > 0 ? `${whole}.${fraction}` : whole;
}

/**
 * Returns the canonical decimal string for `value` — the round-trip target of
 * `formatAmount(parseAmount(value, decimals), decimals)`.
 */
export function normaliseAmount(value: string, decimals: number): string {
  return formatAmount(parseAmount(value, decimals), decimals);
}

/** Options for {@link formatAmountLocale}. */
export interface FormatAmountLocaleOptions {
  /** BCP 47 locale tag, for example `"de-DE"` or `"en-US"`. */
  locale: string;
  /**
   * Minimum fractional digits to show, padded with trailing zeros. Defaults
   * to 0. Must be an integer between 0 and the token's `decimals`.
   */
  minimumFractionDigits?: number;
  /**
   * Maximum fractional digits to show. Defaults to the token's `decimals`.
   * A value whose exact fraction is longer is rejected instead of rounded.
   */
  maximumFractionDigits?: number;
}

/** Options for {@link parseAmountLocale}. */
export interface ParseAmountLocaleOptions {
  /** BCP 47 locale tag, for example `"de-DE"` or `"en-US"`. */
  locale: string;
}

interface LocaleSeparators {
  decimal: string;
  group: string | undefined;
  primaryGroupSize: number;
  secondaryGroupSize: number;
}

// Reads separators and grouping sizes from Intl.NumberFormat. Only a fixed
// sentinel BigInt is formatted here; amount digits never go through Number.
function localeSeparators(locale: string): LocaleSeparators {
  if (typeof locale !== "string" || locale.trim() === "") {
    throw new AmountError(
      `locale must be a non-empty BCP 47 language tag, got ${JSON.stringify(locale)}.`,
    );
  }
  let decimalFormat: Intl.NumberFormat;
  let integerFormat: Intl.NumberFormat;
  try {
    decimalFormat = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
    integerFormat = new Intl.NumberFormat(locale, {
      useGrouping: true,
      maximumFractionDigits: 0,
    });
  } catch {
    throw new AmountError(`locale ${JSON.stringify(locale)} is not a valid BCP 47 language tag.`);
  }
  const decimal = decimalFormat
    .formatToParts(1n)
    .find((part) => part.type === "decimal")?.value;
  if (!decimal) {
    throw new AmountError(`locale ${JSON.stringify(locale)} has no decimal separator.`);
  }
  const parts = integerFormat.formatToParts(1234567890123456789n);
  const group = parts.find((part) => part.type === "group")?.value;
  if (group !== undefined && group === decimal) {
    throw new AmountError(
      `locale ${JSON.stringify(locale)} uses the same separator for grouping and decimals; it is ambiguous.`,
    );
  }
  const sizes: number[] = [];
  let current = 0;
  for (const part of parts) {
    if (part.type === "integer") {
      current += part.value.length;
    } else if (part.type === "group") {
      sizes.push(current);
      current = 0;
    }
  }
  sizes.push(current);
  const primaryGroupSize = sizes[sizes.length - 1] || 3;
  const secondaryGroupSize = sizes.length > 1 ? sizes[sizes.length - 2] : primaryGroupSize;
  return { decimal, group, primaryGroupSize, secondaryGroupSize };
}

function groupIntegerDigits(digits: string, info: LocaleSeparators): string {
  const { group, primaryGroupSize, secondaryGroupSize } = info;
  if (!group || digits.length <= primaryGroupSize) return digits;
  const chunks: string[] = [];
  let end = digits.length;
  chunks.unshift(digits.slice(Math.max(0, end - primaryGroupSize), end));
  end -= primaryGroupSize;
  while (end > 0) {
    const start = Math.max(0, end - secondaryGroupSize);
    chunks.unshift(digits.slice(start, end));
    end = start;
  }
  return chunks.join(group);
}

/**
 * Formats a raw `bigint` amount for a locale: the integer part uses the
 * locale's grouping (for example `1,234,567.5` in `en-US`, `1.234.567,5` in
 * `de-DE`, `12,34,567.5` in `hi-IN`) and the exact fractional digits use the
 * locale's decimal separator. No amount arithmetic goes through `Number`.
 *
 * `minimumFractionDigits` pads with trailing zeros, and
 * `maximumFractionDigits` rejects an amount that would need rounding (throws
 * `AmountError`), keeping the formatted value exact and round-trippable with
 * {@link parseAmountLocale}.
 */
export function formatAmountLocale(
  value: bigint,
  decimals: number,
  options: FormatAmountLocaleOptions,
): string {
  const scale = assertDecimals(decimals);
  if (!options || typeof options !== "object") {
    throw new AmountError("options with a locale are required.");
  }
  const info = localeSeparators(options.locale);
  const minimumFractionDigits = options.minimumFractionDigits ?? 0;
  const maximumFractionDigits = options.maximumFractionDigits ?? scale;
  if (
    !Number.isInteger(minimumFractionDigits) ||
    minimumFractionDigits < 0 ||
    minimumFractionDigits > scale
  ) {
    throw new AmountError(
      `minimumFractionDigits must be an integer between 0 and ${scale}, got ${String(minimumFractionDigits)}.`,
    );
  }
  if (
    !Number.isInteger(maximumFractionDigits) ||
    maximumFractionDigits < 0 ||
    maximumFractionDigits > scale
  ) {
    throw new AmountError(
      `maximumFractionDigits must be an integer between 0 and ${scale}, got ${String(maximumFractionDigits)}.`,
    );
  }
  if (minimumFractionDigits > maximumFractionDigits) {
    throw new AmountError(
      `minimumFractionDigits (${minimumFractionDigits}) must not exceed maximumFractionDigits (${maximumFractionDigits}).`,
    );
  }

  const canonical = formatAmount(value, scale);
  const [whole = "0", exactFraction = ""] = canonical.split(".");
  if (exactFraction.length > maximumFractionDigits) {
    throw new AmountError(
      `amount has ${exactFraction.length} fractional digits, more than maximumFractionDigits ${maximumFractionDigits}; it would be rounded.`,
    );
  }
  const fraction = exactFraction.padEnd(minimumFractionDigits, "0");
  const grouped = groupIntegerDigits(whole, info);
  return fraction.length > 0 ? `${grouped}${info.decimal}${fraction}` : grouped;
}

/**
 * Parses a decimal string written in a locale's separators (for example
 * `1.234,5` in `de-DE`, `1 234,5` in `fr-FR` with a no-break space, or
 * `12,34,567.5` in `hi-IN`) into a raw `bigint` amount. Grouping is optional
 * but, when present, must follow the locale's group sizes. Ambiguous input —
 * a foreign separator, a repeated decimal separator or misplaced groups — is
 * rejected with `AmountError`. The validated digits are delegated to
 * {@link parseAmount}, so precision, sign and decimal checks stay identical.
 */
export function parseAmountLocale(
  text: string,
  decimals: number,
  options: ParseAmountLocaleOptions,
): bigint {
  const scale = assertDecimals(decimals);
  if (typeof text !== "string") {
    throw new AmountError(`amount must be a string, got ${typeof text}.`);
  }
  if (!options || typeof options !== "object") {
    throw new AmountError("options with a locale are required.");
  }
  const info = localeSeparators(options.locale);
  const { decimal, group } = info;
  if (decimal.length === 0) {
    throw new AmountError(`locale ${JSON.stringify(options.locale)} has no decimal separator.`);
  }
  if (text.length === 0) {
    throw new AmountError("amount must not be empty.");
  }
  const parts = text.split(decimal);
  if (parts.length > 2) {
    throw new AmountError(
      `amount ${JSON.stringify(text)} has more than one decimal separator ${JSON.stringify(decimal)}; it is ambiguous.`,
    );
  }
  const wholePart = parts[0] ?? "";
  const fractionPart = parts.length === 2 ? parts[1] : undefined;
  if (fractionPart !== undefined) {
    if (fractionPart.length === 0 || !/^\d+$/.test(fractionPart)) {
      throw new AmountError(
        `amount ${JSON.stringify(text)} has an invalid fractional part for locale ${JSON.stringify(options.locale)}.`,
      );
    }
  }

  let wholeDigits: string;
  if (group && wholePart.includes(group)) {
    const groups = wholePart.split(group);
    if (groups.some((part) => part.length === 0 || !/^\d+$/.test(part))) {
      throw new AmountError(
        `amount ${JSON.stringify(text)} has misplaced grouping separator ${JSON.stringify(group)}.`,
      );
    }
    for (let index = 0; index < groups.length; index++) {
      const fromRight = groups.length - 1 - index;
      const length = groups[index]!.length;
      if (fromRight === 0) {
        if (length !== info.primaryGroupSize) {
          throw new AmountError(
            `amount ${JSON.stringify(text)} has an invalid group size for locale ${JSON.stringify(options.locale)}.`,
          );
        }
      } else if (index === 0) {
        if (length > info.secondaryGroupSize) {
          throw new AmountError(
            `amount ${JSON.stringify(text)} has an invalid group size for locale ${JSON.stringify(options.locale)}.`,
          );
        }
      } else if (length !== info.secondaryGroupSize) {
        throw new AmountError(
          `amount ${JSON.stringify(text)} has an invalid group size for locale ${JSON.stringify(options.locale)}.`,
        );
      }
    }
    wholeDigits = groups.join("");
  } else {
    if (!/^\d*$/.test(wholePart)) {
      throw new AmountError(
        `amount ${JSON.stringify(text)} contains a separator that is not valid for locale ${JSON.stringify(options.locale)}.`,
      );
    }
    wholeDigits = wholePart;
  }
  if (wholeDigits.length === 0 && fractionPart === undefined) {
    throw new AmountError(`amount ${JSON.stringify(text)} has no digits.`);
  }

  const canonicalWhole = wholeDigits.length === 0 ? "0" : wholeDigits;
  const canonical = fractionPart === undefined ? canonicalWhole : `${canonicalWhole}.${fractionPart}`;
  return parseAmount(canonical, scale);
}

/** Cached token metadata, keyed by contract address. */
const tokenInfoCache = new Map<string, TokenInfo>();

/** Drops every cached token metadata entry (used by tests and after reorgs). */
export function clearTokenInfoCache(): void {
  tokenInfoCache.clear();
}

/** RPC settings for {@link rpcTokenInfoSource}; both default to testnet. */
export interface TokenInfoSourceOptions {
  rpcUrl?: string;
  networkPassphrase?: string;
}

/**
 * A `TokenInfoSource` that reads `decimals()`, `symbol()` and `name()` from a
 * SEP-41 contract by simulating view calls against Soroban RPC. Simulation
 * needs no funded source account, so no keypair is involved.
 */
export function rpcTokenInfoSource(options: TokenInfoSourceOptions = {}): TokenInfoSource {
  const rpcUrl = options.rpcUrl ?? TESTNET_RPC_URL;
  const networkPassphrase = options.networkPassphrase ?? TESTNET_NETWORK_PASSPHRASE;
  const server = new RpcServer(rpcUrl);

  const readOne = async (token: string, method: string): Promise<unknown> => {
    const operation = new Contract(token).call(method);
    const transaction = new TransactionBuilder(new Account(NULL_ACCOUNT, "0"), {
      fee: BASE_FEE,
      networkPassphrase,
    })
      .addOperation(operation)
      .setTimeout(30)
      .build();
    const simulation = await server.simulateTransaction(transaction);
    if (Api.isSimulationError(simulation)) {
      throw new AmountError(`Simulating ${method}() on ${token} failed: ${simulation.error}`);
    }
    return scValToNative(simulation.result!.retval);
  };

  return {
    async getTokenInfo(token: string): Promise<TokenInfo> {
      const decimals = await readOne(token, "decimals");
      const symbol = await readOne(token, "symbol");
      const name = await readOne(token, "name");
      return {
        decimals: Number(decimals),
        symbol: String(symbol),
        name: String(name),
      };
    },
  };
}

/**
 * Reads and caches `decimals`, `symbol` and `name` for `token`. The cache is
 * keyed by contract address, so repeated calls (and the `EscrowClient` method)
 * cost one round of RPC the first time only.
 */
export async function getTokenInfo(
  token: string,
  source: TokenInfoSource = rpcTokenInfoSource(),
): Promise<TokenInfo> {
  const address = assertContractAddress(token);
  const cached = tokenInfoCache.get(address);
  if (cached) return cached;

  const info = await source.getTokenInfo(address);
  const decimals = assertDecimals(Number(info?.decimals));
  const result: TokenInfo = {
    decimals,
    symbol: String(info.symbol),
    name: String(info.name),
  };
  tokenInfoCache.set(address, result);
  return result;
}
