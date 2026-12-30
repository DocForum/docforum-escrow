# ADR 0019: Per-token maximum escrow amount cap for a guarded mainnet beta

Status: Accepted (2026-12-28)

## Context

Issue #56 (Phase E5). Hard rule 4 keeps the contract on testnet until a
security review, and even after one an unknown bug could still exist. A
staged mainnet launch with capped amounts limits the damage of such a bug
while real usage builds confidence: the worst case of an undiscovered
deposit or accounting flaw is bounded by the amount one escrow can hold,
not by the contract's whole balance.

The guard has to be cheap, verifiable on-chain, and impossible to loosen
without a new deployment. A deploy-time per-token maximum amount fits all
three: no admin role, no setter, and a read-only getter that integrators
and monitors can compare against the recorded deployment.

## Decision

### Configuration

`__constructor(allowed_tokens: Vec<Address>, pause_admin: Address,
token_caps: Vec<TokenCap>)` stores an immutable `Vec<TokenCap>` in instance
storage under the appended `DataKey::TokenCaps` key. `TokenCap` is:

```rust
pub struct TokenCap {
    pub token: Address,
    pub max_amount: i128,
}
```

- **An empty `token_caps` list means no token is capped** — the legacy
  behavior, and the shape existing deployments and tests already have.
  When the list is empty the key is not written at all, so storage layout
  and existing test snapshots are unchanged.
- **A token absent from a non-empty list is uncapped.** The alternative
  (default-deny: an unlisted token is disallowed) was rejected: the
  deploy-time token allowlist (issue #36) already decides which tokens are
  accepted, and a deployment should be able to cap only one volatile token
  without having to enumerate every other allowed token. The two lists stay
  orthogonal: the allowlist says *which* tokens may be used, the cap list
  says *how much* one escrow in a token may hold.
- Duplicate entries for the same token are looked up in order, so the first
  entry wins. `scripts/deploy` rejects duplicates and unquoted amounts
  before it uploads anything, and records the caps with the deployment.
- `max_amount` is a positive i128 in the token's base units. A
  zero/negative value is accepted by the constructor and blocks every
  positive deposit for that token (`TokenCapExceeded`), which is a safe
  fail-closed configuration; use the allowlist to disallow a token
  outright instead.

The cap is read-only from the contract's point of view: there is no setter
and no upgrade path. Raising or lowering a cap means deploying a new
instance with a new constructor argument. `get_token_caps() -> Vec<TokenCap>`
exposes the configuration on-chain, mirroring `get_allowed_tokens()`.

### Enforcement

The cap is **per escrow**: the total amount one escrow may hold in that
token. The boundary is inclusive — an amount equal to `max_amount` is
accepted, anything greater is rejected with `Error::TokenCapExceeded`
(provisional code `5600`, issue number × 100 + 0; maintainers assign the
final code).

Every deposit path enforces it, before any authorization prompt or token
transfer:

- **Every creation entry point** — `create_escrow`, its split, release-time,
  acceptance, attester, uniqueness, releasers, options, from, streamed and
  milestone variants — funnels through `create_escrow_with_payees_inner`,
  which checks the escrow `amount`. Batch `create_escrows` checks each item
  in the same shared path and stays atomic: one over-cap item reverts the
  whole batch. Recurring `fund_next` creates each period escrow through the
  same path; `create_schedule` also rejects a period amount over the cap up
  front.
- **`top_up`** checks the *resulting* total (`data.amount + amount`), not
  the increment, so many small top-ups cannot walk an escrow past the cap.
- **Pooled escrows** check `funding_target` at creation and the resulting
  funded total in `contribute`. Since contributions cannot exceed the
  target, the target check is the binding one; the contribution check keeps
  the invariant local to the deposit path.
- **`import_from`** checks the imported `amount` (migration is a deposit
  path, like the pause gate), so an old escrow above the new deployment's
  cap cannot be migrated into it.
- **Outbound paths never read the cap.** `release`, `refund` (all paths),
  `settle`, `settle_many`, `withdraw`, `release_milestone`,
  `release_with_attestation` and `claim_refund` keep working for existing
  escrows regardless of the cap, consistent with the pause decision
  (ADR 0011) and the timeout/lock-safety rules (ADR 0004): a guard may
  refuse new exposure, never trap funds that are already escrowed.

### Staged-launch plan

The purpose of the cap is to bound the blast radius of an unknown bug while
the deployment earns confidence. Cap levels are set per token in base units
at deploy time and are raised only by deploying a new instance.

| Stage | Per-escrow cap (example, 7-decimal token) | Entry criteria | Exit criteria |
|---|---|---|---|
| 0 — testnet | none (`token_caps: []`) | any time | Phase E4 security review complete; mainnet go/no-go |
| 1 — guarded beta | 100 units (e.g. `100_0000000` = 100 USDC) | review done, multisig `pause_admin` deployed | 2 weeks with no loss/XOR incident, solvency monitor clean (`balance >= liabilities`), no high-severity findings |
| 2 — beta | 1 000 units | stage 1 exit criteria | 4 weeks clean, at least one independent integrator live, incident runbook exercised |
| 3 — wider beta | 10 000 units | stage 2 exit criteria | 30 days clean, monitoring and alerts stable, maintainer sign-off |
| 4 — uncapped | none (`token_caps: []`) | maintainers explicitly decide the guard is no longer needed | — |

The exact unit amounts and durations are maintainers' launch parameters,
recorded in the deployment entry for each instance; the table fixes the
*procedure*, not the final numbers. A cap is a guard against unknown
contract bugs, not a substitute for the security review, the emergency
pause (ADR 0011), or solvency monitoring (issue #39). It also does not
bound total TVL: an attacker or a normal user can create many escrows each
at the cap. Staged TVL limits, if needed, are an off-chain operational
choice (the pause custodian can stop new deposits at any time).

**Redeploy to raise the cap:**

1. Deploy the new instance with the higher `token_caps` list using
   `scripts/deploy` (`--token-caps '<json array>'`), verify the on-chain
   WASM hash and record the deployment as usual. The `--token-caps` argument
   is in the deploy command and `get_token_caps()` exposes the result
   on-chain, so the cap schedule is auditable.
2. Point new creation routing at the new instance. Old escrows remain on
   the old instance, where outbound paths work even if the old instance is
   paused.
3. Pause the old instance's new deposits via its `pause_admin` once the new
   instance is verified, if the old instance should stop accepting new
   escrows.
4. Ordinary funded escrows whose amount is at or below the new cap may be
   migrated with `export_to` / `import_from` (consent-gated, issue #117).
   Escrows above the new cap cannot be imported; they settle on the old
   instance. Pooled, streamed, milestone and recurring records are not
   migratable and mature on the instance that created them.
5. `top_up` on the old instance stays bounded by the old cap forever; a
   user who needs a larger escrow creates it on the new instance.

Lowering a cap uses the same redeploy flow; the new instance simply rejects
imports and creations above the lower limit. The old instance's existing
escrows are never affected by outbound paths.

## Options considered

- **Default-deny unlisted tokens** — rejected (see above): duplicates the
  allowlist and forces every deployment that caps one token to list all
  allowed tokens.
- **Global contract cap (total liabilities) instead of per escrow** —
  rejected for this issue: it would require tracking and rejecting against
  aggregate state on every deposit path, and the issue explicitly asks for
  a per-token, per-escrow maximum. Aggregate exposure remains an operational
  concern (pause, monitoring).
- **Admin-settable cap** — rejected: a setter would give a contract-level
  role power over new deposits and could be used to block a token or raise
  the guard without redeploying. Immutability keeps the blast radius
  fixed and auditable, matching the allowlist and pause-admin design.
- **Cap at creation only** — rejected: `top_up` would let an escrow grow
  without bound, defeating the guard. `top_up` checks the resulting total.

## Consequences

- The constructor gains a third argument (`token_caps`), so **deployment
  scripts, CI deploy commands and the SDK's generated
  `Client.deploy` signature change**. All in-repo call sites are updated
  to pass `--token_caps '[]'`; a deployment that wants caps passes the
  JSON array of `{ "token": "C...", "max_amount": "..." }`.
- Fill in the new read-only `get_token_caps()` entry point in the contract
  surface docs and the generated SDK bindings; the SDK adds
  `EscrowClient.getTokenCaps()` (minor, additive).
- New provisional error `TokenCapExceeded = 5600` (maintainers renumber to
  the next free final code when folding contract changes).
- Tests in `contracts/escrow/tests/token_cap.rs` cover constructor storage,
  at-cap acceptance, one-over rejection, uncapped tokens, empty caps,
  `top_up` to and past the cap, batch atomicity, streamed and milestone
  creation, pooled creation/contribution and recurring schedule/fund_next.
- No storage-layout change for existing deployments: `DataKey::TokenCaps`
  is appended and only written when the cap list is non-empty.
- Residual risk: the cap bounds one escrow, not total exposure; a
  misconfigured cap (wrong token decimals) is a launch-parameter risk that
  the recorded deployment and `get_token_caps()` make detectable. Not yet
  deployed to testnet — requires a redeploy with the new constructor.
