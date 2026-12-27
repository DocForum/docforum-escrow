import { beforeEach, describe, expect, it, vi } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import {
  clearTokenInfoCache,
  formatAmount,
  getTokenInfo,
  parseAmount,
  type TokenInfo,
  type TokenInfoSource,
} from "../src/amounts.js";
import {
  TOKEN_METADATA_DEBOUNCE_MS,
  canSubmitCreate,
  createTokenMetadataController,
  formatEscrowAmount,
  initialTokenMetadataState,
  isValidContractAddress,
  validateCreateAmount,
  type TokenMetadata,
  type TokenMetadataState,
} from "../../examples/web-demo/src/token-metadata.js";

const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const TOKEN_USDC = "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
const TOKEN_OTHER = "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ";
const ACCOUNT_ADDRESS = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("web-demo token metadata helper", () => {
  beforeEach(() => {
    clearTokenInfoCache();
    vi.useRealTimers();
  });

  describe("isValidContractAddress", () => {
    it("matches StrKey.isValidContract for valid and invalid inputs", () => {
      const samples = [
        TESTNET_XLM_SAC,
        TOKEN_USDC,
        TOKEN_OTHER,
        ACCOUNT_ADDRESS,
        "",
        "not-an-address",
        "C123",
        // Corrupted last checksum character
        `${TOKEN_USDC.slice(0, -1)}7`,
        TOKEN_USDC.toLowerCase(),
      ];
      for (const sample of samples) {
        expect(isValidContractAddress(sample)).toBe(StrKey.isValidContract(sample));
      }
    });
  });

  describe("state machine transitions", () => {
    it("transitions idle -> invalid -> loading -> ready -> idle", async () => {
      vi.useFakeTimers();
      const states: TokenMetadataState[] = [];
      const loadTokenInfo = vi.fn(async (): Promise<TokenMetadata> => ({
        decimals: 6,
        symbol: "USDC",
        name: "USD Coin",
      }));

      const controller = createTokenMetadataController({
        loadTokenInfo,
        onStateChange: (state) => states.push(state),
      });

      controller.setToken("   ");
      expect(states.at(-1)).toEqual({ status: "idle" });
      expect(loadTokenInfo).not.toHaveBeenCalled();

      controller.setToken("not-a-contract");
      expect(states.at(-1)?.status).toBe("invalid");
      expect(loadTokenInfo).not.toHaveBeenCalled();

      controller.setToken(`  ${TOKEN_USDC}  `);
      expect(states.at(-1)).toEqual({ status: "loading", token: TOKEN_USDC });
      expect(loadTokenInfo).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS);
      expect(loadTokenInfo).toHaveBeenCalledTimes(1);
      expect(loadTokenInfo).toHaveBeenCalledWith(TOKEN_USDC);
      expect(states.at(-1)).toEqual({
        status: "ready",
        token: TOKEN_USDC,
        info: { decimals: 6, symbol: "USDC", name: "USD Coin" },
      });

      controller.setToken("");
      expect(states.at(-1)).toEqual({ status: "idle" });
      controller.dispose();
    });

    it("transitions to error when metadata read fails", async () => {
      vi.useFakeTimers();
      const states: TokenMetadataState[] = [];
      const controller = createTokenMetadataController({
        loadTokenInfo: async () => {
          throw new Error("RPC timeout");
        },
        onStateChange: (state) => states.push(state),
      });

      controller.setToken(TOKEN_USDC);
      expect(states.at(-1)).toEqual({ status: "loading", token: TOKEN_USDC });

      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS);
      expect(states.at(-1)).toEqual({
        status: "error",
        token: TOKEN_USDC,
        message: "RPC timeout",
      });
      controller.dispose();
    });
  });

  describe("stale-response handling", () => {
    it("ignores an older response that resolves after a newer token finishes", async () => {
      vi.useFakeTimers();
      const states: TokenMetadataState[] = [];
      const first = deferred<TokenMetadata>();
      const second = deferred<TokenMetadata>();

      const loadTokenInfo = vi.fn((token: string) =>
        token === TOKEN_USDC ? first.promise : second.promise,
      );

      const controller = createTokenMetadataController({
        loadTokenInfo,
        onStateChange: (state) => states.push(state),
      });

      controller.setToken(TOKEN_USDC);
      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS);
      expect(loadTokenInfo).toHaveBeenCalledWith(TOKEN_USDC);

      // User switches to a second token before the first resolves.
      controller.setToken(TOKEN_OTHER);
      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS);
      expect(loadTokenInfo).toHaveBeenCalledWith(TOKEN_OTHER);

      // Newer request resolves first.
      second.resolve({ decimals: 7, symbol: "XLM", name: "Lumen" });
      await Promise.resolve();
      expect(states.at(-1)).toEqual({
        status: "ready",
        token: TOKEN_OTHER,
        info: { decimals: 7, symbol: "XLM", name: "Lumen" },
      });

      // Older request resolves later — must be ignored.
      first.resolve({ decimals: 6, symbol: "USDC", name: "USD Coin" });
      await Promise.resolve();
      expect(states.at(-1)).toEqual({
        status: "ready",
        token: TOKEN_OTHER,
        info: { decimals: 7, symbol: "XLM", name: "Lumen" },
      });

      controller.dispose();
    });

    it("ignores stale rejections and cancels pending debounced calls", async () => {
      vi.useFakeTimers();
      const states: TokenMetadataState[] = [];
      const first = deferred<TokenMetadata>();
      const loadTokenInfo = vi.fn(() => first.promise);

      const controller = createTokenMetadataController({
        loadTokenInfo,
        onStateChange: (state) => states.push(state),
      });

      controller.setToken(TOKEN_USDC);
      // Edit again before debounce elapses: first debounce should never fire.
      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS - 100);
      controller.setToken(TOKEN_OTHER);
      await vi.advanceTimersByTimeAsync(TOKEN_METADATA_DEBOUNCE_MS);
      expect(loadTokenInfo).toHaveBeenCalledTimes(1);
      expect(loadTokenInfo).toHaveBeenCalledWith(TOKEN_OTHER);

      // User clears input before in-flight promise rejects.
      controller.setToken("");
      expect(states.at(-1)).toEqual({ status: "idle" });

      first.reject(new Error("stale failure"));
      await Promise.resolve();
      expect(states.at(-1)).toEqual({ status: "idle" });

      controller.dispose();
    });

    it("ignores responses arriving after dispose", async () => {
      const states: TokenMetadataState[] = [];
      const pending = deferred<TokenMetadata>();

      const controller = createTokenMetadataController({
        loadTokenInfo: () => pending.promise,
        onStateChange: (state) => states.push(state),
        debounceMs: 0,
      });

      controller.setToken(TOKEN_USDC);
      expect(states).toEqual([{ status: "loading", token: TOKEN_USDC }]);

      controller.dispose();
      pending.resolve({ decimals: 6, symbol: "USDC", name: "USD Coin" });
      await Promise.resolve();
      expect(states).toEqual([{ status: "loading", token: TOKEN_USDC }]);
    });
  });

  describe("amount validation and Create enablement", () => {
    it("converts a 6-decimal token accurately (1.5 -> 1500000n, not 15000000n)", async () => {
      const source: TokenInfoSource = {
        async getTokenInfo(): Promise<TokenInfo> {
          return { decimals: 6, symbol: "USDC", name: "USD Coin" };
        },
      };
      const info = await getTokenInfo(TOKEN_USDC, source);
      const tokenState: TokenMetadataState = { status: "ready", token: TOKEN_USDC, info };

      const validation = validateCreateAmount("1.5", tokenState, parseAmount);
      expect(validation).toEqual({ status: "valid", baseUnits: 1_500_000n });
      expect(
        canSubmitCreate({
          configured: true,
          hasSigner: true,
          tokenState,
          amountValidation: validation,
        }),
      ).toBe(true);
    });

    it("re-validates and rejects excess precision when switching from 7 to 6 decimals", () => {
      const xlmState: TokenMetadataState = {
        status: "ready",
        token: TESTNET_XLM_SAC,
        info: { decimals: 7, symbol: "XLM", name: "Lumen" },
      };
      const usdcState: TokenMetadataState = {
        status: "ready",
        token: TOKEN_USDC,
        info: { decimals: 6, symbol: "USDC", name: "USD Coin" },
      };

      const validForXlm = validateCreateAmount("1.1234567", xlmState, parseAmount);
      expect(validForXlm).toEqual({ status: "valid", baseUnits: 11_234_567n });

      const invalidForUsdc = validateCreateAmount("1.1234567", usdcState, parseAmount);
      expect(invalidForUsdc.status).toBe("invalid");
      if (invalidForUsdc.status === "invalid") {
        expect(invalidForUsdc.message).toMatch(/6/);
      }
      expect(
        canSubmitCreate({
          configured: true,
          hasSigner: true,
          tokenState: usdcState,
          amountValidation: invalidForUsdc,
        }),
      ).toBe(false);
    });

    it("disables Create and refuses to parse amounts until token metadata is ready", () => {
      const nonReadyStates: TokenMetadataState[] = [
        initialTokenMetadataState(""),
        initialTokenMetadataState("bad-address"),
        initialTokenMetadataState(TOKEN_USDC),
        { status: "error", token: TOKEN_USDC, message: "simulation failed" },
      ];

      for (const tokenState of nonReadyStates) {
        const parseSpy = vi.fn(parseAmount);
        const amountValidation = validateCreateAmount("1.5", tokenState, parseSpy);
        expect(amountValidation).toEqual({ status: "waiting" });
        expect(parseSpy).not.toHaveBeenCalled();
        expect(
          canSubmitCreate({
            configured: true,
            hasSigner: true,
            tokenState,
            amountValidation,
          }),
        ).toBe(false);
      }
    });
  });

  describe("formatEscrowAmount", () => {
    it("formats with real decimals, symbol, and raw base units when ready", () => {
      const usdcState: TokenMetadataState = {
        status: "ready",
        token: TOKEN_USDC,
        info: { decimals: 6, symbol: "USDC", name: "USD Coin" },
      };
      expect(formatEscrowAmount(1_500_000n, usdcState, formatAmount)).toBe(
        "1.5 USDC (1500000 base units)",
      );
    });

    it("shows raw base units with a note (never a guessed formatted value) when loading or failed", () => {
      const formatSpy = vi.fn(formatAmount);

      expect(
        formatEscrowAmount(1_500_000n, { status: "loading", token: TOKEN_USDC }, formatSpy),
      ).toBe("1500000 base units (loading token metadata…)");

      expect(
        formatEscrowAmount(
          1_500_000n,
          { status: "error", token: TOKEN_USDC, message: "RPC down" },
          formatSpy,
        ),
      ).toBe("1500000 base units (token metadata unavailable: RPC down)");

      expect(formatSpy).not.toHaveBeenCalled();
    });

    it("supports custom localized formatters and templates", () => {
      const usdcState: TokenMetadataState = {
        status: "ready",
        token: TOKEN_USDC,
        info: { decimals: 6, symbol: "USDC", name: "USD Coin" },
      };
      const localized = formatEscrowAmount(
        1_500_000n,
        usdcState,
        (value, decimals) => formatAmount(value, decimals).replace(".", ","),
        {
          readyWithSymbol: (amount, symbol, raw) => `${amount} ${symbol} (${raw} unidades base)`,
          ready: (amount, raw) => `${amount} (${raw} unidades base)`,
          loading: (raw) => `${raw} unidades base (cargando…)`,
          error: (raw, message) => `${raw} unidades base (error: ${message})`,
          invalid: (raw) => `${raw} unidades base (inválido)`,
          idle: (raw) => `${raw} unidades base (sin cargar)`,
        },
      );
      expect(localized).toBe("1,5 USDC (1500000 unidades base)");
    });
  });
});
