// Flow:
//   1. Successful round: create a pool, inspect `getPooledPhase` ("open"),
//      have two contributors fund it to the target, inspect `getPooledPhase`
//      ("funded"), then release to the payee.
//   2. Failed round with contributions: create a short-deadline pool, have one
//      contributor partially fund it, wait for the deadline via
//      `getLedgerTime`, inspect `getPooledPhase` ("failed"), and `claimRefund`.
//   3. Empty failed round: create a short-deadline pool with zero
//      contributions and close it after the deadline with `closeFailedRound`.
//
//   npm run build && node examples/pooled-escrow.ts   (from sdk/)
//
// Fresh keypairs are generated and Friendbot-funded at runtime — no secrets.
import { EscrowClient } from "../dist/esm/index.js";
import { AMOUNT, CONTRACT_ID, TOKEN, fundedKeypair, run, step } from "./_shared.ts";

async function waitForLedgerTime(client: EscrowClient, target: bigint): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const { closeTime } = await client.getLedgerTime({ maxAgeMs: 0 });
    if (closeTime >= target) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Timed out waiting for ledger closeTime >= ${target}`);
}

run(async () => {
  step("Funding fresh creator, payee, releaser and two contributor keypairs on testnet…");
  const [creator, payee, releaser, contributorA, contributorB] = await Promise.all([
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
  ]);
  const client = new EscrowClient({ contractId: CONTRACT_ID });
  const { closeTime } = await client.getLedgerTime({ maxAgeMs: 0 });

  // ── 1. Successful round ──────────────────────────────────────────────────
  step(`Creating a pooled escrow targeting ${AMOUNT} stroops…`);
  const { escrowId: fundedPoolId } = await client.createPooledEscrow({
    creator,
    payee: payee.publicKey(),
    token: TOKEN,
    fundingTarget: AMOUNT,
    conditionRef: "example-pooled-funded",
    releaser: releaser.publicKey(),
    fundingDeadline: closeTime + 300n,
  });

  const before = await client.getPooledPhase(fundedPoolId);
  console.log(`  pool #${fundedPoolId} before contributions: phase=${before.phase}, remaining=${before.remaining}`);

  step("Two contributors fund the pool up to its target…");
  await client.contribute({ escrowId: fundedPoolId, payer: contributorA, amount: 600_000n });
  await client.contribute({ escrowId: fundedPoolId, payer: contributorB, amount: 400_000n });

  const after = await client.getPooledPhase(fundedPoolId);
  console.log(`  pool #${fundedPoolId} after contributions: phase=${after.phase}, remaining=${after.remaining}`);

  step("Releasing the funded pool to the payee…");
  const released = await client.release({ escrowId: fundedPoolId, caller: releaser });
  console.log(`  released in tx ${released.txHash}`);
  console.log(`  phase: ${(await client.getPooledPhase(fundedPoolId)).phase}`);

  // ── 2 & 3. Failed rounds (partial contribution + empty round) ────────────
  const { closeTime: now } = await client.getLedgerTime({ maxAgeMs: 0 });
  const shortDeadline = now + 25n;

  step(`Creating two short-deadline pools (deadline ${shortDeadline}) to demonstrate failure paths…`);
  const { escrowId: partialPoolId } = await client.createPooledEscrow({
    creator,
    payee: payee.publicKey(),
    token: TOKEN,
    fundingTarget: AMOUNT,
    conditionRef: "example-pooled-failed-partial",
    releaser: releaser.publicKey(),
    fundingDeadline: shortDeadline,
  });
  const { escrowId: emptyPoolId } = await client.createPooledEscrow({
    creator,
    payee: payee.publicKey(),
    token: TOKEN,
    fundingTarget: AMOUNT,
    conditionRef: "example-pooled-failed-empty",
    releaser: releaser.publicKey(),
    fundingDeadline: shortDeadline,
  });

  await client.contribute({ escrowId: partialPoolId, payer: contributorA, amount: 400_000n });
  console.log(`  contributor A funded 400000/${AMOUNT} stroops on pool #${partialPoolId}; pool #${emptyPoolId} has 0`);

  step("Waiting for the short funding deadline to pass on-chain…");
  await waitForLedgerTime(client, shortDeadline);

  const failedPhase = await client.getPooledPhase(partialPoolId);
  console.log(`  pool #${partialPoolId} phase=${failedPhase.phase}, remaining=${failedPhase.remaining}`);

  step("Contributor A claims their refund from the failed partial pool…");
  const claimed = await client.claimRefund({ escrowId: partialPoolId, contributor: contributorA });
  console.log(`  claimed in tx ${claimed.txHash}; status=${await client.getStatus(partialPoolId)}`);

  step("Closing the empty failed pool permissionlessly via closeFailedRound…");
  const closed = await client.closeFailedRound(emptyPoolId, { source: contributorB });
  console.log(`  closed in tx ${closed.txHash}; status=${await client.getStatus(emptyPoolId)}`);
});
