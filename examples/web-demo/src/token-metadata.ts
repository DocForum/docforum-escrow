// Pure token-metadata state machine and amount helpers for the web demo
// (issue #600). Kept free of React and package imports so it can be unit-tested
// directly by the workspace test runner without adding a runner to web-demo.

export const TOKEN_METADATA_DEBOUNCE_MS = 400;

export interface TokenMetadata {
  decimals: number;
  symbol: string;
  name: string;
}

export type TokenMetadataState =
  | { status: "idle" }
  | { status: "loading"; token: string }
  | { status: "ready"; token: string; info: TokenMetadata }
  | { status: "invalid"; token: string; message: string }
  | { status: "error"; token: string; message: string };

export type AmountValidationErrorCode = "empty" | "nonPositive" | "parse";

export type AmountValidationResult =
  | { status: "waiting" }
  | { status: "valid"; baseUnits: bigint }
  | { status: "invalid"; code: AmountValidationErrorCode; message: string };

export interface EscrowAmountTemplates {
  readyWithSymbol: (amount: string, symbol: string, raw: string) => string;
  ready: (amount: string, raw: string) => string;
  loading: (raw: string) => string;
  error: (raw: string, message: string) => string;
  invalid: (raw: string) => string;
  idle: (raw: string) => string;
}

const DEFAULT_AMOUNT_TEMPLATES: EscrowAmountTemplates = {
  readyWithSymbol: (amount, symbol, raw) => `${amount} ${symbol} (${raw} base units)`,
  ready: (amount, raw) => `${amount} (${raw} base units)`,
  loading: (raw) => `${raw} base units (loading token metadata…)`,
  error: (raw, message) => `${raw} base units (token metadata unavailable: ${message})`,
  invalid: (raw) => `${raw} base units (invalid token address)`,
  idle: (raw) => `${raw} base units (token metadata not loaded)`,
};

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const CONTRACT_VERSION_BYTE = 2 << 3; // 0x10 ("C...")

function crc16XModem(bytes: Uint8Array): number {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/**
 * Validates a Stellar Soroban contract StrKey (`C...`, 56-character RFC 4648
 * base32 with contract version byte and CRC16-XModem checksum).
 */
export function isValidContractAddress(value: string): boolean {
  if (value.length !== 56 || value[0] !== "C") {
    return false;
  }
  // 56 base32 chars = 280 bits = 35 bytes (1 version + 32 payload + 2 checksum).
  const bytes = new Uint8Array(35);
  let buffer = 0;
  let bitsLeft = 0;
  let byteIndex = 0;

  for (let i = 0; i < value.length; i += 1) {
    const val = BASE32_ALPHABET.indexOf(value[i]);
    if (val === -1) {
      return false;
    }
    buffer = (buffer << 5) | val;
    bitsLeft += 5;
    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      bytes[byteIndex] = (buffer >> bitsLeft) & 0xff;
      byteIndex += 1;
    }
  }

  if (bytes[0] !== CONTRACT_VERSION_BYTE) {
    return false;
  }

  const expectedCrc = crc16XModem(bytes.subarray(0, 33));
  const actualCrc = bytes[33] | (bytes[34] << 8);
  return expectedCrc === actualCrc;
}

export function initialTokenMetadataState(rawToken: string): TokenMetadataState {
  const token = rawToken.trim();
  if (token === "") {
    return { status: "idle" };
  }
  if (!isValidContractAddress(token)) {
    return {
      status: "invalid",
      token,
      message: "Enter a valid Stellar contract address (starts with C, 56 characters).",
    };
  }
  return { status: "loading", token };
}

export interface TokenMetadataControllerOptions {
  loadTokenInfo: (token: string) => Promise<TokenMetadata>;
  onStateChange: (state: TokenMetadataState) => void;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export interface TokenMetadataController {
  setToken: (rawToken: string) => void;
  dispose: () => void;
}

/**
 * Coordinates debounced token-metadata reads and ignores stale responses
 * whenever the token input changes or the controller is disposed.
 */
export function createTokenMetadataController(
  options: TokenMetadataControllerOptions,
): TokenMetadataController {
  const {
    loadTokenInfo,
    onStateChange,
    debounceMs = TOKEN_METADATA_DEBOUNCE_MS,
    setTimer = (fn, ms) => setTimeout(fn, ms),
    clearTimer = (handle) => clearTimeout(handle),
  } = options;

  let requestId = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cancelPendingTimer = () => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const runFetch = (id: number, token: string) => {
    loadTokenInfo(token).then(
      (info) => {
        if (id !== requestId) {
          return;
        }
        onStateChange({ status: "ready", token, info });
      },
      (cause: unknown) => {
        if (id !== requestId) {
          return;
        }
        onStateChange({
          status: "error",
          token,
          message: cause instanceof Error ? cause.message : String(cause),
        });
      },
    );
  };

  return {
    setToken(rawToken: string) {
      requestId += 1;
      const currentId = requestId;
      cancelPendingTimer();

      const nextState = initialTokenMetadataState(rawToken);
      onStateChange(nextState);

      if (nextState.status !== "loading") {
        return;
      }

      if (debounceMs <= 0) {
        runFetch(currentId, nextState.token);
        return;
      }

      timer = setTimer(() => {
        timer = undefined;
        if (currentId !== requestId) {
          return;
        }
        runFetch(currentId, nextState.token);
      }, debounceMs);
    },

    dispose() {
      requestId += 1;
      cancelPendingTimer();
    },
  };
}

/**
 * Validates the create form's amount against the loaded token's decimals.
 * Never falls back to a guessed scale when metadata is not ready.
 */
export function validateCreateAmount(
  amountText: string,
  tokenState: TokenMetadataState,
  parse: (value: string, decimals: number) => bigint,
): AmountValidationResult {
  if (tokenState.status !== "ready") {
    return { status: "waiting" };
  }
  const trimmed = amountText.trim();
  if (trimmed === "") {
    return { status: "invalid", code: "empty", message: "Enter an amount." };
  }
  try {
    const baseUnits = parse(trimmed, tokenState.info.decimals);
    if (baseUnits <= 0n) {
      return { status: "invalid", code: "nonPositive", message: "Amount must be greater than 0." };
    }
    return { status: "valid", baseUnits };
  } catch (cause) {
    return {
      status: "invalid",
      code: "parse",
      message: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

export function canSubmitCreate(params: {
  configured: boolean;
  hasSigner: boolean;
  tokenState: TokenMetadataState;
  amountValidation: AmountValidationResult;
}): boolean {
  return (
    params.configured &&
    params.hasSigner &&
    params.tokenState.status === "ready" &&
    params.amountValidation.status === "valid"
  );
}

/**
 * Formats an escrow amount using the token's real decimals and symbol, always
 * keeping the raw base-unit integer visible. While loading or on failure,
 * shows only the raw base units with a clear note — never a guessed scale.
 */
export function formatEscrowAmount(
  amount: bigint,
  tokenState: TokenMetadataState,
  format: (value: bigint, decimals: number) => string,
  templates: EscrowAmountTemplates = DEFAULT_AMOUNT_TEMPLATES,
): string {
  const raw = amount.toString();
  if (tokenState.status === "ready") {
    const symbol = tokenState.info.symbol.trim();
    const formatted = format(amount, tokenState.info.decimals);
    return symbol
      ? templates.readyWithSymbol(formatted, symbol, raw)
      : templates.ready(formatted, raw);
  }
  if (tokenState.status === "loading") {
    return templates.loading(raw);
  }
  if (tokenState.status === "error") {
    return templates.error(raw, tokenState.message);
  }
  if (tokenState.status === "invalid") {
    return templates.invalid(raw);
  }
  return templates.idle(raw);
}
