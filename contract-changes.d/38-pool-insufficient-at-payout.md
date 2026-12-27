bump: patch
---
Issue #38: every payout (`release`, `refund`, `cancel`, `settle`, approvals and
batch settlement, `release_milestone`, `claim_refund`) now checks the contract's
token balance first and returns `PoolInsufficient` when it no longer covers the
amount, for example after a clawback. Behaviour is unchanged when funds suffice.
