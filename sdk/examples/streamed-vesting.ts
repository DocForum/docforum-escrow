// Flow: create a short linear vesting stream with a cliff, poll `getVesting`
// before the cliff, make two `withdraw` calls as funds vest, then `refund`
// before `end` to split unpaid vested funds (to the payee) and unvested funds
// (back to the payer), and finally inspect `getVesting` after `end`.
//
//   npm run build && node examples/streamed-vesting.ts   (from sdk/)
//
// Fresh payer/payee/releaser keypairs are generated and Friendbot-funded at
// runtime — no secrets anywhere.
import { EscrowClient, timelineOf } from "../dist/esm/index.js";
import { AMOUNT, CONTRACT_ID, TOKEN, fundedKeypair, run, step } from "./_shared.ts";

async function waitForLedgerTime(client: EscrowClient, target: bigint): Promise<void> {
  for (let i = 0; i < 45; i++) {
    const { closeTime } = await client.getLedgerTime({ maxAgeMs: 0 });
    if (closeTime >= target) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Timed out waiting for ledger closeTime >= ${target}`);
}

async function waitForClaimable(client: EscrowClient, escrowId: bigint) {
  for (let i = 0; i < 20; i++) {
    const info = await client.getVesting(escrowId);
    if (info.claimableAmount > 0n) return info;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw new Error(`Timed out waiting for claimableAmount > 0 on escrow #${escrowId}`);
}

run(async () => {
  step("Funding fresh payer, payee and releaser keypairs on testnet…");
  const [payer, payee, releaser] = await Promise.all([
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
  ]);
  const client = new EscrowClient({ contractId: CONTRACT_ID });

  // Anchor the short stream (< 2 minutes) to the current ledger close time.
  const { closeTime } = await client.getLedgerTime({ maxAgeMs: 0 });
  const schedule = {
    start: closeTime,
    cliff: closeTime + 15n,
    end: closeTime + 70n,
  };

  step("Planned vesting timeline (deterministic SDK helper):");
  for (const entry of timelineOf({ amount: AMOUNT, schedule })) {
    console.log(
      `  ${entry.kind.padEnd(5)} @ ${entry.timestamp}: vested=${entry.vestedAmount} (unlocks +${entry.unlocks})`,
    );
  }

  step(`Creating a streamed escrow locking ${AMOUNT} stroops…`);
  const { escrowId, txHash } = await client.createStreamedEscrow({
    payer,
    payee: payee.publicKey(),
    token: TOKEN,
    amount: AMOUNT,
    conditionRef: "example-streamed-vesting",
    releaser: releaser.publicKey(),
    schedule,
  });
  console.log(`  stream #${escrowId} funded in tx ${txHash}`);

  step("Polling getVesting before the cliff (claimable must be 0)…");
  const beforeCliff = await client.getVesting(escrowId);
  console.log(
    `  vested=${beforeCliff.vestedAmount}, withdrawn=${beforeCliff.withdrawnAmount}, claimable=${beforeCliff.claimableAmount}`,
  );

  step("Waiting for the cliff to pass…");
  await waitForLedgerTime(client, schedule.cliff + 2n);
  const afterCliff = await client.getVesting(escrowId);
  console.log(
    `  vested=${afterCliff.vestedAmount}, withdrawn=${afterCliff.withdrawnAmount}, claimable=${afterCliff.claimableAmount}`,
  );

  step("First payee withdrawal after cliff…");
  const firstWithdraw = await client.withdraw({ escrowId, payee });
  console.log(`  withdrew ${firstWithdraw.amount} stroops in tx ${firstWithdraw.txHash}`);

  step("Waiting for more funds to vest before the second withdrawal…");
  const beforeSecond = await waitForClaimable(client, escrowId);
  console.log(
    `  vested=${beforeSecond.vestedAmount}, withdrawn=${beforeSecond.withdrawnAmount}, claimable=${beforeSecond.claimableAmount}`,
  );

  step("Second payee withdrawal…");
  const secondWithdraw = await client.withdraw({ escrowId, payee });
  console.log(`  withdrew ${secondWithdraw.amount} stroops in tx ${secondWithdraw.txHash}`);

  step("Waiting for more funds to vest, then refunding before end to split vested vs unvested…");
  await waitForClaimable(client, escrowId);
  const refunded = await client.refund({ escrowId, caller: releaser });
  console.log(`  refunded in tx ${refunded.txHash}`);
  console.log(`  status: ${await client.getStatus(escrowId)}`); // Refunded

  step("Waiting until after stream end, then polling getVesting one last time…");
  await waitForLedgerTime(client, schedule.end + 2n);
  const afterEnd = await client.getVesting(escrowId);
  console.log(
    `  after end (settled): total=${afterEnd.totalAmount}, vested=${afterEnd.vestedAmount}, withdrawn=${afterEnd.withdrawnAmount}, claimable=${afterEnd.claimableAmount}`,
  );
});
