---
"@docforum/escrow-sdk": minor
---

Add locale-aware amount helpers (issue #542). `formatAmountLocale(value, decimals, { locale, minimumFractionDigits?, maximumFractionDigits? })` formats the integer part with the locale's grouping and joins the exact fractional digits with the locale's decimal separator, all in `bigint` and strings with no `Number` conversion. `parseAmountLocale(text, decimals, { locale })` accepts the locale's grouping and decimal separators, rejects ambiguous or misplaced grouping, and delegates to `parseAmount`. `formatAmount` and `parseAmount` are unchanged. Additive only; no contract change.
