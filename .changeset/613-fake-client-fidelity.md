---
"@docforum/escrow-sdk": minor
---

Align `FakeEscrowClient` (`@docforum/escrow-sdk/testing`) with on-chain settlement, acceptance, release-time, and refund rules (#613):

- `getEscrow` now rejects with `FakeEscrowError("NotFound")` after an escrow settles (`Released`, `Refunded`, or `Cancelled`), matching ADR 0013 storage reclamation; `getStatus` continues to return the settled status and subsequent mutations still throw `NotFunded`.
- `release` now enforces `ReleaseTooEarly` (`releaseNotBefore` against the fake clock) and `AcceptanceRequired` (`requiresAcceptance` without prior `accept`).
- `accept` and `cancel` are modelled on `FakeEscrowClient` to exercise acceptance-gated flows.
- `refund` now allows voluntary refunds by the stored `payee` and records the settlement payout destination (`refundTo` on refund/cancel, `payee` on release) via `getSettlement`.

### Migration note

Unit tests that called `fake.getEscrow(id)` after `release` or `refund` will now receive `FakeEscrowError("NotFound")` just as the live contract throws `NotFoundError`. Read `fake.getStatus(id)` to assert terminal status, or call `fake.getSettlement(id)` to inspect the settled payout destination and amount. Tests releasing an escrow created with `requiresAcceptance: true` must call `fake.accept({ escrowId, payee })` first, and tests releasing an escrow with `releaseNotBefore` must advance `FakeClock` past `releaseNotBefore`.
