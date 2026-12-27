---
file: README.md
section: Getting started
---
### Locale-aware amount helpers

For UI input and display, `formatAmountLocale(value, decimals, { locale, minimumFractionDigits?, maximumFractionDigits? })` formats a raw `bigint` with the locale's grouping and decimal separator, and `parseAmountLocale(text, decimals, { locale })` parses the same format back to a `bigint` and rejects ambiguous input. Both stay in `bigint`/strings, never `Number`, and leave `formatAmount`/`parseAmount` unchanged. See [`sdk/README.md`](sdk/README.md#token-aware-amounts) for examples.
