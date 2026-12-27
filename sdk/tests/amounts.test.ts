import { beforeEach, describe, it, expect } from 'vitest';
import {
  parseAmount,
  parseAmountLocale,
  formatAmount,
  formatAmountLocale,
  normaliseAmount,
  getTokenInfo,
  clearTokenInfoCache,
  AmountError,
  type TokenInfo,
  type TokenInfoSource,
} from '../src/amounts.js';

const DECIMALS_XLM = 7;
const DECIMALS_USDC = 6;
const DECIMALS_ZERO = 0;
const DECIMALS_HIGH = 18;

// Real contract strkeys (encoded from 32-byte payloads) so address validation
// exercises the same check callers hit.
const TOKEN_A = 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526';
const TOKEN_B = 'CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ';

describe('parseAmount', () => {
  it('parses whole numbers', () => {
    expect(parseAmount('12', DECIMALS_XLM)).toBe(120000000n);
    expect(parseAmount('0', DECIMALS_XLM)).toBe(0n);
  });

  it('parses fractional amounts', () => {
    expect(parseAmount('12.5', DECIMALS_XLM)).toBe(125000000n);
    expect(parseAmount('0.0000001', DECIMALS_XLM)).toBe(1n);
    expect(parseAmount('0.00001', DECIMALS_USDC)).toBe(10n);
  });

  it('parses leading dot amounts', () => {
    expect(parseAmount('.5', DECIMALS_XLM)).toBe(5000000n);
    expect(parseAmount('12', DECIMALS_XLM)).toBe(120000000n);
  });

  it('parses with zero decimals', () => {
    expect(parseAmount('123', DECIMALS_ZERO)).toBe(123n);
    expect(() => parseAmount('1.5', DECIMALS_ZERO)).toThrow(AmountError);
  });

  it('parses very large amounts', () => {
    expect(parseAmount('1000000000000000000000', DECIMALS_HIGH)).toBe(
      1000000000000000000000000000000000000000n,
    );
  });

  it('rejects excess precision instead of rounding', () => {
    expect(() => parseAmount('0.00000001', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('1.12345678', DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects float and exponent notation', () => {
    expect(() => parseAmount('1e3', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('1e-3', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('1E3', DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects negative amounts, including -0', () => {
    expect(() => parseAmount('-1', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('-0', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('-0.0', DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects thousands separators and whitespace', () => {
    expect(() => parseAmount('1,234', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('1 23', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount(' 12', DECIMALS_XLM)).toThrow(AmountError);
    expect(() => parseAmount('12.5 ', DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects malformed inputs', () => {
    for (const bad of ['', '.', '1.2.3', 'abc', '12.5a', '+.', '+', '0.']) {
      expect(() => parseAmount(bad, DECIMALS_XLM)).toThrow(AmountError);
    }
  });

  it('rejects invalid decimals', () => {
    for (const bad of [-1, 1.5, NaN, Infinity, 255]) {
      expect(() => parseAmount('1', bad)).toThrow(AmountError);
    }
  });

  it('normalises leading zeros and trailing fraction zeros', () => {
    expect(parseAmount('0012.500', DECIMALS_XLM)).toBe(125000000n);
  });
});

describe('formatAmount', () => {
  it('formats whole amounts', () => {
    expect(formatAmount(120000000n, DECIMALS_XLM)).toBe('12');
    expect(formatAmount(0n, DECIMALS_XLM)).toBe('0');
  });

  it('formats fractional amounts', () => {
    expect(formatAmount(125000000n, DECIMALS_XLM)).toBe('12.5');
    expect(formatAmount(1n, DECIMALS_XLM)).toBe('0.0000001');
    expect(formatAmount(1n, DECIMALS_USDC)).toBe('0.000001');
  });

  it('formats with zero decimals', () => {
    expect(formatAmount(123n, DECIMALS_ZERO)).toBe('123');
  });

  it('rejects negative values', () => {
    expect(() => formatAmount(-1n, DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects non-bigint values', () => {
    expect(() => formatAmount(12 as unknown as bigint, DECIMALS_XLM)).toThrow(AmountError);
    expect(() => formatAmount(1.5 as unknown as bigint, DECIMALS_XLM)).toThrow(AmountError);
  });

  it('rejects invalid decimals', () => {
    for (const bad of [-1, 1.5, NaN, Infinity, 255]) {
      expect(() => formatAmount(1n, bad)).toThrow(AmountError);
    }
  });
});

describe('normaliseAmount', () => {
  it('strips leading zeros and trailing fraction zeros', () => {
    expect(normaliseAmount('0012.500', DECIMALS_XLM)).toBe('12.5');
    expect(normaliseAmount('0.0000000', DECIMALS_XLM)).toBe('0');
    expect(normaliseAmount('.5', DECIMALS_XLM)).toBe('0.5');
  });

  it('rejects excess precision', () => {
    expect(() => normaliseAmount('0.00000001', DECIMALS_XLM)).toThrow(AmountError);
  });
});

describe('property: format(parse(x)) == normalise(x)', () => {
  const decimalSets = [DECIMALS_ZERO, DECIMALS_USDC, DECIMALS_XLM, DECIMALS_HIGH];

  const randomInt = (max: number): number => Math.floor(Math.random() * (max + 1));

  const randomDigits = (length: number): string => {
    let out = '';
    for (let i = 0; i < length; i++) {
      out += String(randomInt(9));
    }
    return out;
  };

  const randomAmountString = (decimals: number): string => {
    const integerLen = randomInt(6);
    const integerPart = integerLen === 0 ? '0' : randomDigits(integerLen);
    const fracLen = decimals === 0 ? 0 : randomInt(decimals);
    const fracPart = fracLen > 0 ? randomDigits(fracLen) : '';
    return fracPart ? `${integerPart}.${fracPart}` : integerPart;
  };

  it('holds for random valid inputs across decimal sets', () => {
    for (let iter = 0; iter < 500; iter++) {
      const decimals = decimalSets[randomInt(decimalSets.length - 1)];
      const input = randomAmountString(decimals);
      const parsed = parseAmount(input, decimals);
      const formatted = formatAmount(parsed, decimals);
      const normalised = normaliseAmount(input, decimals);
      expect(formatted).toBe(normalised);
      expect(parseAmount(formatted, decimals)).toBe(0n + parsed);
    }
  });

  it('round-trips arbitrary bigints', () => {
    for (let iter = 0; iter < 500; iter++) {
      const decimals = decimalSets[randomInt(decimalSets.length - 1)];
      const raw = BigInt(randomDigits(randomInt(20) + 1));
      const formatted = formatAmount(raw, decimals);
      expect(parseAmount(formatted, decimals)).toBe(0n + raw);
    }
  });

  it('rejects inputs with one extra fractional digit', () => {
    for (const decimals of decimalSets) {
      const input = `0.${randomDigits(decimals + 1)}`;
      expect(() => parseAmount(input, decimals)).toThrow(AmountError);
    }
  });
});

describe('formatAmountLocale', () => {
  const locales = [
    { locale: 'en-US', decimal: '.', group: ',', integer: '1,234,567', lakh: '12,345,678' },
    { locale: 'de-DE', decimal: ',', group: '.', integer: '1.234.567', lakh: '12.345.678' },
    { locale: 'fr-FR', decimal: ',', group: '\u202f', integer: '1\u202f234\u202f567', lakh: '12\u202f345\u202f678' },
    { locale: 'hi-IN', decimal: '.', group: ',', integer: '12,34,567', lakh: '1,23,45,678' },
  ];

  it('uses each locale grouping and decimal separator', () => {
    // 12.5 and 1234567.5 with 7 decimals.
    for (const { locale, decimal, integer } of locales) {
      expect(formatAmountLocale(125_000_000n, 7, { locale })).toBe(`12${decimal}5`);
      expect(formatAmountLocale(12_345_675_000_000n, 7, { locale })).toBe(`${integer}${decimal}5`);
      expect(formatAmountLocale(0n, 7, { locale })).toBe('0');
    }
  });

  it('uses lakh grouping in hi-IN', () => {
    const hi = locales.find((entry) => entry.locale === 'hi-IN')!;
    expect(formatAmountLocale(123_456_780_000_000n, 7, { locale: 'hi-IN' })).toBe(hi.lakh);
    expect(formatAmountLocale(123_456_000_000n, 7, { locale: 'hi-IN' })).toBe(`12${hi.group}345.6`);
  });

  it('pads with minimumFractionDigits and rejects values over maximumFractionDigits', () => {
    expect(formatAmountLocale(125_000_000n, 7, { locale: 'de-DE', minimumFractionDigits: 2 })).toBe('12,50');
    expect(formatAmountLocale(12_000_000n, 7, { locale: 'en-US', minimumFractionDigits: 2 })).toBe('1.20');
    expect(formatAmountLocale(12_550_000n, 7, { locale: 'en-US', maximumFractionDigits: 3 })).toBe('1.255');
    expect(() =>
      formatAmountLocale(12_550_000n, 7, { locale: 'en-US', maximumFractionDigits: 2 }),
    ).toThrow(AmountError);
  });

  it('rejects invalid options and locales', () => {
    expect(() => formatAmountLocale(1n, 7, { locale: '' })).toThrow(AmountError);
    expect(() => formatAmountLocale(1n, 7, { locale: 'not a locale!' })).toThrow(AmountError);
    expect(() => formatAmountLocale(1n, 7, { locale: 'en-US', minimumFractionDigits: -1 })).toThrow(AmountError);
    expect(() => formatAmountLocale(1n, 7, { locale: 'en-US', maximumFractionDigits: 8 })).toThrow(AmountError);
    expect(() =>
      formatAmountLocale(1n, 7, { locale: 'en-US', minimumFractionDigits: 3, maximumFractionDigits: 2 }),
    ).toThrow(AmountError);
  });

  it('keeps amounts beyond Number.MAX_SAFE_INTEGER exact', () => {
    const huge = 90_071_992_547_409_931_234_567n; // 25 digits, way over 2^53
    expect(formatAmountLocale(huge, 7, { locale: 'en-US' })).toBe('9,007,199,254,740,993.1234567');
    expect(formatAmountLocale(huge, 7, { locale: 'de-DE' })).toBe('9.007.199.254.740.993,1234567');
    expect(formatAmountLocale(huge, 7, { locale: 'fr-FR' })).toBe(
      '9\u202f007\u202f199\u202f254\u202f740\u202f993,1234567',
    );
    expect(formatAmountLocale(huge, 7, { locale: 'hi-IN' })).toBe(
      '9,00,71,99,25,47,40,993.1234567',
    );
  });
});

describe('parseAmountLocale', () => {
  const cases = [
    { locale: 'en-US', text: '1,234,567.5', expected: 12_345_675_000_000n },
    { locale: 'de-DE', text: '1.234.567,5', expected: 12_345_675_000_000n },
    { locale: 'fr-FR', text: '1\u202f234\u202f567,5', expected: 12_345_675_000_000n },
    { locale: 'hi-IN', text: '12,34,567.5', expected: 12_345_675_000_000n },
  ];

  it('parses each locale separators', () => {
    for (const { locale, decimal, text, expected } of [
      { locale: 'en-US', decimal: '.', text: '1,234,567.5', expected: 12_345_675_000_000n },
      { locale: 'de-DE', decimal: ',', text: '1.234.567,5', expected: 12_345_675_000_000n },
      { locale: 'fr-FR', decimal: ',', text: '1\u202f234\u202f567,5', expected: 12_345_675_000_000n },
      { locale: 'hi-IN', decimal: '.', text: '12,34,567.5', expected: 12_345_675_000_000n },
    ]) {
      expect(parseAmountLocale(text, 7, { locale })).toBe(expected);
      expect(parseAmountLocale(`1234567${decimal}5`, 7, { locale })).toBe(expected);
    }
  });

  it('parses ungrouped, leading-decimal and zero forms', () => {
    expect(parseAmountLocale(',5', 7, { locale: 'de-DE' })).toBe(5_000_000n);
    expect(parseAmountLocale('0,0000001', 7, { locale: 'de-DE' })).toBe(1n);
    expect(parseAmountLocale('0', 7, { locale: 'fr-FR' })).toBe(0n);
    expect(parseAmountLocale('1\u202f234', 2, { locale: 'fr-FR' })).toBe(123_400n);
  });

  it('rejects ambiguous and foreign separators', () => {
    expect(() => parseAmountLocale('1.234,5', 7, { locale: 'en-US' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1,234.5', 7, { locale: 'de-DE' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1,2,3,4', 7, { locale: 'en-US' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1.23.456', 7, { locale: 'de-DE' })).toThrow(AmountError);
    expect(() => parseAmountLocale('123,456', 7, { locale: 'hi-IN' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1.2,5', 7, { locale: 'de-DE' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1,234,5', 7, { locale: 'de-DE' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1.234.5', 7, { locale: 'en-US' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1,,234', 7, { locale: 'en-US' })).toThrow(AmountError);
  });

  it('rejects malformed, negative and excess-precision input', () => {
    for (const bad of ['', ',', '1,', 'abc', '-1,5', ' 1,5', '1,5 ']) {
      expect(() => parseAmountLocale(bad, 7, { locale: 'de-DE' })).toThrow(AmountError);
    }
    expect(() => parseAmountLocale('1,12345678', 7, { locale: 'de-DE' })).toThrow(AmountError);
    expect(() => parseAmountLocale('1', 7, { locale: '' })).toThrow(AmountError);
  });

  it('round-trips formatted values in every locale, including huge amounts', () => {
    const values = [
      0n,
      1n,
      12_550_000n,
      125_000_000n,
      90_071_992_547_409_931_234_567n,
      123_456_789_012_345_678_901_234_567_890n,
    ];
    for (const { locale } of cases) {
      for (const value of values) {
        const text = formatAmountLocale(value, 7, { locale });
        expect(parseAmountLocale(text, 7, { locale })).toBe(value);
      }
    }
  });
});

describe('getTokenInfo', () => {
  const makeSource = (
    info: TokenInfo,
    onCall?: () => void,
  ): TokenInfoSource & { calls: number } => {
    const state = {
      calls: 0,
      async getTokenInfo() {
        state.calls += 1;
        onCall?.();
        return { decimals: info.decimals, symbol: info.symbol, name: info.name };
      },
    };
    return state;
  };

  beforeEach(() => {
    clearTokenInfoCache();
  });

  it('reads decimals, symbol and name from the token contract', async () => {
    const source = makeSource({ decimals: 7, symbol: 'XLM', name: 'Lumen' });
    const info = await getTokenInfo(TOKEN_A, source);
    expect(info).toEqual({ decimals: 7, symbol: 'XLM', name: 'Lumen' });
    expect(source.calls).toBe(1);
  });

  it('caches results per token address', async () => {
    const source = makeSource({ decimals: 6, symbol: 'USDC', name: 'USD Coin' });
    const a = await getTokenInfo(TOKEN_A, source);
    const b = await getTokenInfo(TOKEN_A, source);
    expect(a).toEqual(b);
    expect(source.calls).toBe(1);
  });

  it('caches independently for different tokens', async () => {
    const source = makeSource({ decimals: 7, symbol: 'XLM', name: 'Lumen' });
    await getTokenInfo(TOKEN_A, source);
    await getTokenInfo(TOKEN_B, source);
    expect(source.calls).toBe(2);
  });

  it('rejects invalid decimals returned by the contract', async () => {
    const source: TokenInfoSource = {
      async getTokenInfo() {
        return { decimals: -1, symbol: 'BAD', name: 'Bad' };
      },
    };
    await expect(getTokenInfo(TOKEN_A, source)).rejects.toThrow(AmountError);
  });

  it('rejects invalid token addresses', async () => {
    const source = makeSource({ decimals: 7, symbol: 'XLM', name: 'Lumen' });
    await expect(getTokenInfo('not-an-address', source)).rejects.toThrow(AmountError);
  });
});
