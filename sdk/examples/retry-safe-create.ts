// Flow: create an escrow with `unique: true` (contract `unique_ref`),
// simulate a lost response by retrying the exact same call, show how
// `DuplicateConditionRef` is handled and recovered via `getUniqueEscrow`, and
// verify that retrying with mismatched terms is rejected.
//
//   npm run build && node examples/retry-safe-create.ts   (from sdk/)
//
// Fresh payer/payee/releaser keypairs are generated and Friendbot-funded at
// runtime — no secrets anywhere.
import {
  EscrowClient,
  UniqueEscrowMismatchError,
} from "../dist/esm/index.js";
import { AMOUNT, CONTRACT_ID, TOKEN, fundedKeypair, run, step } from "./_shared.ts";

run(async () => {
  step("Funding fresh payer, payee and releaser keypairs on testnet…");
  const [payer, payee, releaser] = await Promise.all([
    fundedKeypair(),
    fundedKeypair(),
    fundedKeypair(),
  ]);
  const client = new EscrowClient({ contractId: CONTRACT_ID });

  const request = {
    payer,
    payee: payee.publicKey(),
    token: TOKEN,
    amount: AMOUNT,
    conditionRef: "example-retry-safe-create",
    releaser: releaser.publicKey(),
    unique: true as const,
  };

  step("Creating a retry-safe escrow with unique: true…");
  const first = await client.createEscrow(request);
  console.log(`  created escrow #${first.escrowId} (existing=${first.existing}) in tx ${first.txHash}`);

  step("Simulating a lost response by retrying the exact same createEscrow call…");
  // Internally the contract rejects the duplicate (payer, conditionRef) with
  // DuplicateConditionRef; EscrowClient catches it, calls getUniqueEscrow, and
  // returns the existing escrow after verifying its terms match.
  const retried = await client.createEscrow(request);
  if (!retried.existing || retried.escrowId !== first.escrowId) {
    throw new Error(`Expected existing escrow #${first.escrowId}, got ${JSON.stringify(retried)}`);
  }
  console.log(
    `  recovered escrow #${retried.escrowId} (existing=${retried.existing}, status=${retried.status}, txHash=${retried.txHash})`,
  );

  step("Recovering the escrow id directly with getUniqueEscrow…");
  const recoveredId = await client.getUniqueEscrow(payer, request.conditionRef);
  console.log(`  getUniqueEscrow(payer, "${request.conditionRef}") -> #${recoveredId}`);
  if (recoveredId !== first.escrowId) {
    throw new Error(`Expected #${first.escrowId}, got ${recoveredId}`);
  }

  step("Retrying the same conditionRef with different terms must be rejected…");
  try {
    await client.createEscrow({ ...request, amount: AMOUNT * 2n });
    throw new Error("expected mismatched retry to be rejected");
  } catch (error) {
    if (!(error instanceof UniqueEscrowMismatchError)) throw error;
    console.log(`  rejected as expected: ${error.message}`);
  }
});
