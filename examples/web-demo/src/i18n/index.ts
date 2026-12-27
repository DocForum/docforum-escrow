// Zero-dependency i18n helpers: catalogue lookup, locale negotiation, and
// locale-aware date / bigint-safe amount formatting. Catalogues are bundled
// (no runtime fetches).
import { formatAmount as formatPlainAmount } from "@docforum/escrow-sdk";
import { en, type Messages } from "./en.js";
import { es } from "./es.js";

export type { Messages };
export type MessageKey = keyof Messages;
export type Translate = (key: MessageKey, params?: Record<string, string | number>) => string;

export const catalogues = { en, es } as const satisfies Record<string, Messages>;
export type Locale = keyof typeof catalogues;
export const LOCALES = Object.keys(catalogues) as Locale[];
export const DEFAULT_LOCALE: Locale = "en";

/** Native display names for the selector. */
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", es: "Español" };

/** Maps a BCP 47 tag (`es-MX`, `EN_us`) to a supported locale, else English. */
export function resolveLocale(tag: string | undefined | null): Locale {
  const primary = (tag ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
  return (LOCALES as string[]).includes(primary) ? (primary as Locale) : DEFAULT_LOCALE;
}

/** First supported entry of `navigator.languages`, falling back to English. */
export function detectLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  for (const tag of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const primary = (tag ?? "").toLowerCase().split(/[-_]/)[0] ?? "";
    if ((LOCALES as string[]).includes(primary)) return primary as Locale;
  }
  return DEFAULT_LOCALE;
}

/** Builds a `t(key, params)` that replaces `{name}` and falls back to English. */
export function createTranslator(locale: Locale): Translate {
  const catalogue: Messages = catalogues[locale];
  return (key, params) =>
    (catalogue[key] ?? en[key]).replace(/\{(\w+)\}/g, (match, name: string) =>
      params && name in params ? String(params[name]) : match,
    );
}

/** Explanation for a contract / precondition error code; the code itself stays as-is. */
export function explainError(t: Translate, code: string): string {
  const key = `err_${code}` as MessageKey;
  return key in en ? t(key) : t("err_unknown");
}

/** Unix seconds -> localised date and time via `Intl.DateTimeFormat`. */
export function formatDateTime(unixSeconds: bigint, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(
    new Date(Number(unixSeconds) * 1_000),
  );
}

/**
 * Locale-aware amount with exact `bigint` precision. The SDK has no localised
 * formatter, so: take its exact canonical string, group the integer part with
 * `Intl.NumberFormat` (which accepts `bigint` without rounding) and append the
 * fractional digits verbatim after the locale's decimal separator.
 */
export function formatLocalAmount(value: bigint, decimals: number, locale: Locale): string {
  const [whole = "0", fraction] = formatPlainAmount(value, decimals).split(".");
  const nf = new Intl.NumberFormat(locale, { useGrouping: true });
  const grouped = nf.format(BigInt(whole));
  if (fraction === undefined) return grouped;
  const decimal = nf.formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";
  return `${grouped}${decimal}${fraction}`;
}

/** Percentage from basis points (bps / 100) in the locale's number format. */
export function formatPercentFromBps(bps: number, locale: Locale): string {
  return `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(bps / 100)}%`;
}
