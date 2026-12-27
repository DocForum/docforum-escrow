// Flow: create a 3-period recurring schedule, grant a SEP-41 allowance for
// exactly `totalPeriods × amount`, have a keeper fund two periods (waiting on
// ledger time with `getLedgerTime`), then cancel the schedule.
//
//   npm run build && node examples/recurring-schedule.ts   (from sdk/)
//
// Fresh keypairs are generated and Friendbot-funded at runtime — no secrets.
import {
  EscrowClient,
  scheduleAllowanceExpirationLedger,
  scheduleAllowanceNeeded,
} from "../dist/esm/index.js";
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
  step("Funding fresh payer, payee, releaser and keeper keypairs on testnet…");
  const [payer, payee, releaser, keeper] = await Promise.all([
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
  ]);
  const client = new EscrowClient({ contractId: CONTRACT_ID });

  const latest = await client.getLedgerTime({ maxAgeMs: 0 });
  const periodSeconds = 15n;
  const totalPeriods = 3;

  step(`Creating a ${totalPeriods}-period schedule (${periodSeconds}s per period, ${AMOUNT} stroops each)…`);
  const { scheduleId, txHash } = await client.createSchedule({
    payer,
    payee: payee.publicKey(),
    token: TOKEN,
    amount: AMOUNT,
    conditionRef: "example-recurring-schedule",
    releaser: releaser.publicKey(),
    refundAfterSeconds: 300n,
    periodSeconds,
    totalPeriods,
    firstDue: latest.closeTime, // period 1 is due immediately
  });
  console.log(`  schedule #${scheduleId} created in tx ${txHash}`);

  const schedule = await client.getSchedule(scheduleId);
  const allowanceNeeded = scheduleAllowanceNeeded(schedule); // totalPeriods * amount

  step(`Approving SEP-41 allowance of exactly ${allowanceNeeded} stroops (${totalPeriods} × ${AMOUNT})…`);
  const approved = await client.approveScheduleAllowance({
    payer,
    token: TOKEN,
    amount: allowanceNeeded,
    expirationLedger: scheduleAllowanceExpirationLedger(schedule, latest),
  });
  console.log(`  allowance approved in tx ${approved.txHash}`);

  step("Keeper funds period 1 (already due)…");
  const period1 = await client.fundNext(scheduleId, { source: keeper });
  console.log(`  period 1 -> escrow #${period1.escrowId} in tx ${period1.txHash}`);

  const afterPeriod1 = await client.getSchedule(scheduleId);
  step(`Waiting on ledger time for period 2 (nextDue=${afterPeriod1.nextDue})…`);
  await waitForLedgerTime(client, afterPeriod1.nextDue);

  step("Keeper funds period 2…");
  const period2 = await client.fundNext(scheduleId, { source: keeper });
  console.log(`  period 2 -> escrow #${period2.escrowId} in tx ${period2.txHash}`);

  step("Payer cancels the schedule before period 3…");
  const cancelled = await client.cancelSchedule({ scheduleId, payer });
  console.log(`  cancelled in tx ${cancelled.txHash}`);

  const finalSchedule = await client.getSchedule(scheduleId);
  console.log(
    `  schedule #${scheduleId}: periodsFunded=${finalSchedule.periodsFunded}/${finalSchedule.totalPeriods}, cancelled=${finalSchedule.cancelled}`,
  );
  console.log(
    `  funded period escrows stay Funded: #${period1.escrowId}=${await client.getStatus(period1.escrowId)}, #${period2.escrowId}=${await client.getStatus(period2.escrowId)}`,
  );
});
