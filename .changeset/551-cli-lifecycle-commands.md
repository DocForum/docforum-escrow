---
"@docforum/escrow-sdk": minor
---

Add `accept`, `cancel` and `top-up` commands to the `docforum-escrow` operator CLI (Phase E6, issue #551).

- `accept --escrow-id N` is signed by the payee, `cancel --escrow-id N` and `top-up --escrow-id N --amount UNITS` by the payer.
- All three are mutating commands: they ask for confirmation unless `--yes` is passed, `--dry-run` only simulates, and the signer sources are the same as for `release` and `refund`.
- Contract failures are mapped to clear messages (`AlreadyAccepted`, `AcceptanceNotConfigured`, `NotFunded`, `Paused`, plus a wrong-signer `Unauthorized`). `top-up` says it is a deposit path and is blocked while the contract is paused.
- The help text lists the new commands. No change to the library's public exports or the contract.
