import assert from "node:assert/strict";
import { EscrowClient, Keypair } from "@docforum/escrow-sdk";
import { WalletsKitSigner } from "@docforum/escrow-sdk/signers/wallets-kit";
import { LedgerSigner } from "@docforum/escrow-sdk/signers/ledger";
import { FakeEscrowClient } from "@docforum/escrow-sdk/testing";

assert.equal(typeof EscrowClient, "function");
assert.equal(typeof Keypair.fromSecret, "function");
assert.equal(typeof WalletsKitSigner, "function");
assert.equal(typeof LedgerSigner, "function");
assert.equal(typeof FakeEscrowClient, "function");
console.log("ESM package entrypoints loaded (root, signers/wallets-kit, signers/ledger, testing)");
