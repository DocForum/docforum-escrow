#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { emitKeypressEvents } from "node:readline";
import { stdin, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { Client } from "./generated/contract-client.js";
import { rpcTokenInfoSource, type TokenInfoSource } from "./amounts.js";
import { parseArgs, parseOutputFormat, parseUnitsOption, type Options } from "./cli-args.js";
import { formatShowText, formatSolvencyText, parseCliAmount } from "./cli-amounts.js";
import { checkSolvency, formatSolvencyPrometheus } from "./solvency.js";
import { collectInfo, formatInfo, readSdkVersion } from "./cli-info.js";
import { EscrowClient } from "./index.js";
import { assertTransactionSucceeded } from "./transaction-lifecycle.js";

const TESTNET_RPC = "https://soroban-testnet.stellar.org";
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

export interface CliDeps {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  stdin?: NodeJS.ReadStream;
  stdout?: NodeJS.WriteStream;
  log?: (value: unknown) => void;
  confirm?: (options: Options, message: string) => Promise<boolean>;
  createClient?: (opts: ConstructorParameters<typeof Client>[0]) => Client;
  createRpcServer?: (rpcUrl: string) => rpc.Server;
  checkSolvencyFn?: typeof checkSolvency;
  tokenInfoSource?: TokenInfoSource;
  warn?: (message: string) => void;
  setExitCode?: (code: number) => void;
}

function output(value: unknown, json: boolean, log: (v: unknown) => void): void {
  if (json) log(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item, 2));
  else if (typeof value === "string") log(value);
  else log(value);
}

function required(options: Options, name: string): string {
  const value = options.values[name];
  if (!value) throw new Error(`Missing required option --${name}`);
  return value;
}

async function signer(
  options: Options,
  envVars: NodeJS.ProcessEnv,
  inStream: NodeJS.ReadStream,
  outStream: NodeJS.WriteStream,
): Promise<Keypair> {
  const file = options.values["signer-file"];
  const env = options.values["signer-env"];
  if (file && env) throw new Error("Use only one signer source: --signer-file or --signer-env");
  let secret: string | undefined;
  if (file) secret = (await readFile(file, "utf8")).trim();
  else if (env) secret = envVars[env];
  else if (envVars.DOCFORUM_SECRET_KEY) secret = envVars.DOCFORUM_SECRET_KEY;
  else {
    if (!inStream.isTTY || !inStream.setRawMode) throw new Error("No signer configured; set DOCFORUM_SECRET_KEY or use --signer-file");
    secret = await hiddenPrompt(inStream, outStream);
  }
  if (!secret) throw new Error("Signer secret is empty or unavailable");
  return Keypair.fromSecret(secret);
}

function hiddenPrompt(inStream: NodeJS.ReadStream, outStream: NodeJS.WriteStream): Promise<string> {
  return new Promise((resolve, reject) => {
    emitKeypressEvents(inStream);
    outStream.write("Stellar secret key (input hidden): ");
    inStream.setRawMode(true);
    inStream.resume();
    let value = "";
    const cleanup = () => { inStream.setRawMode(false); inStream.pause(); inStream.off("keypress", onKey); };
    const onKey = (chunk: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === "c") { cleanup(); outStream.write("\n"); reject(new Error("Signer prompt cancelled")); }
      else if (key.name === "return" || key.name === "enter") { cleanup(); outStream.write("\n"); resolve(value); }
      else if (key.name === "backspace") value = value.slice(0, -1);
      else if (chunk && !key.ctrl) value += chunk.replace(/[^\x20-\x7e]/g, "");
    };
    inStream.on("keypress", onKey);
  });
}

async function defaultConfirm(
  options: Options,
  message: string,
  inStream: NodeJS.ReadStream,
  outStream: NodeJS.WriteStream,
): Promise<boolean> {
  if (options.flags.has("yes")) return true;
  if (!inStream.isTTY) throw new Error("Confirmation required; pass --yes for a non-interactive run");
  const prompt = createInterface({ input: inStream, output: outStream });
  try { return (await prompt.question(`${message} [y/N] `)).toLowerCase() === "y"; }
  finally { prompt.close(); }
}

export async function run(deps: CliDeps = {}): Promise<void> {
  const argv = deps.argv ?? process.argv.slice(2);
  const envVars = deps.env ?? process.env;
  const inStream = deps.stdin ?? stdin;
  const outStream = deps.stdout ?? stdout;
  const log = deps.log ?? ((v: unknown) => console.log(v));
  const confirmFn = deps.confirm ?? ((o, m) => defaultConfirm(o, m, inStream, outStream));
  const createClient = deps.createClient ?? ((opts) => new Client(opts));
  const createRpcServer = deps.createRpcServer ?? ((url) => new rpc.Server(url));
  const checkSolvencyFn = deps.checkSolvencyFn ?? checkSolvency;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });

  const options = parseArgs(argv);
  const format = parseOutputFormat(options);
  const json = format === "json";
  if (options.flags.has("version")) {
    output(readSdkVersion(), false, log);
    return;
  }
  if (options.flags.has("help") || !options.command) {
    const help = `docforum-escrow ${options.command ?? "<create|accept|cancel|top-up|status|show|release|refund|list|check-solvency|info>"}\n\nCommon options: --contract-id ID --rpc-url URL --network-passphrase TEXT --format <text|json|prometheus> --json --dry-run\nAmount options: --units <base|token> (default: base; applies to create and top-up)\nSigner options: --signer-file PATH, --signer-env NAME, or DOCFORUM_SECRET_KEY (otherwise prompt)\nState changes require confirmation unless --yes is passed. list requires --from-events. check-solvency needs --tokens (comma-separated contract addresses), supports --format text|json|prometheus, and exits 1 on a shortfall; it needs no signer. info prints the contract version, pause state, token allowlist and next escrow id (read-only, no signer, --json supported). --version prints the SDK version and needs no --contract-id.`;
    output(help, false, log);
    return;
  }
  if (format === "prometheus" && options.command !== "check-solvency") {
    throw new Error("--format prometheus is only supported by check-solvency");
  }
  const contractId = required(options, "contract-id");
  const rpcUrl = options.values["rpc-url"] ?? TESTNET_RPC;
  const rpcHost = new URL(rpcUrl).hostname.toLowerCase();
  const mainnetRpc = rpcHost === "soroban.stellar.org" || /mainnet|pubnet/.test(rpcHost);
  const networkPassphrase = options.values["network-passphrase"] ?? (mainnetRpc ? MAINNET_PASSPHRASE : TESTNET_PASSPHRASE);
  if ((mainnetRpc || networkPassphrase === MAINNET_PASSPHRASE) && !options.flags.has("allow-mainnet")) {
    throw new Error("Mainnet is disabled; pass --allow-mainnet to explicitly enable it");
  }
  const dryRun = options.flags.has("dry-run");
  const mutate = ["create", "accept", "cancel", "top-up", "release", "refund"].includes(options.command);
  if (mutate && !dryRun && !await confirmFn(options, `Submit ${options.command}?`)) {
    output({ cancelled: true }, json, log); return;
  }
  const localSigner = mutate ? await signer(options, envVars, inStream, outStream) : undefined;
  const contract = createClient({
    contractId, rpcUrl, networkPassphrase,
    ...(localSigner ? { publicKey: localSigner.publicKey(), signTransaction: localSigner } : {}),
  });
  const tokenInfoSource = deps.tokenInfoSource ?? rpcTokenInfoSource({ rpcUrl, networkPassphrase });
  const warn = deps.warn ?? ((message: string): void => { console.error(message); });

  let result: unknown;
  switch (options.command) {
    case "create": {
      const payer = localSigner!;
      const token = required(options, "token");
      const units = parseUnitsOption(options.values.units);
      const amount = await parseCliAmount(required(options, "amount"), {
        units,
        token,
        tokenInfoSource,
        warn,
      });
      const tx = await contract.create_escrow({
        payer: payer.publicKey(), payee: required(options, "payee"), token,
        amount, condition_ref: required(options, "condition-ref"),
        releaser: options.values.releaser ?? payer.publicKey(),
        refund_after: options.values["refund-after"] ? BigInt(options.values["refund-after"]) : undefined,
        // The operator CLI only drives plain escrows; the payee-callback and
        // sponsored-refund options stay on the programmatic SDK surface.
        notify_payee: false,
        refund_to: undefined,
        fee_recipient: undefined,
        fee_bps: undefined,
      });
      const simulatedId = tx.result.unwrap();
      if (dryRun) result = { simulated: true, escrowId: simulatedId };
      else { const sent = assertTransactionSucceeded(await tx.signAndSend()); result = { escrowId: sent.result.unwrap(), txHash: sent.sendTransactionResponse?.hash }; }
      break;
    }
    case "top-up": {
      const payer = localSigner!;
      const escrowId = BigInt(required(options, "escrow-id"));
      const units = parseUnitsOption(options.values.units);
      let token = options.values.token;
      if (units === "token" && !token) {
        const escrow = (await contract.get_escrow({ escrow_id: escrowId })).result.unwrap();
        token = escrow.token;
      }
      const amount = await parseCliAmount(required(options, "amount"), {
        units,
        token,
        tokenInfoSource,
        warn,
      });
      const tx = await contract.top_up({ escrow_id: escrowId, payer: payer.publicKey(), amount });
      tx.result.unwrap();
      if (dryRun) result = { simulated: true, escrowId, amount };
      else { const sent = assertTransactionSucceeded(await tx.signAndSend()); result = { escrowId, amount, txHash: sent.sendTransactionResponse?.hash }; }
      break;
    }
    case "status": result = (await contract.get_status({ escrow_id: BigInt(required(options, "escrow-id")) })).result.unwrap().tag; break;
    case "show": {
      const escrow = (await contract.get_escrow({ escrow_id: BigInt(required(options, "escrow-id")) })).result.unwrap();
      result = json ? escrow : await formatShowText(escrow, { tokenInfoSource, warn });
      break;
    }
    case "accept": {
      const payee = localSigner!;
      const args = { escrow_id: BigInt(required(options, "escrow-id")), payee: payee.publicKey() };
      const tx = await contract.accept(args);
      tx.result.unwrap();
      if (dryRun) result = { simulated: true, escrowId: args.escrow_id };
      else { const sent = assertTransactionSucceeded(await tx.signAndSend()); result = { escrowId: args.escrow_id, txHash: sent.sendTransactionResponse?.hash }; }
      break;
    }
    case "cancel": {
      const payer = localSigner!;
      const args = { escrow_id: BigInt(required(options, "escrow-id")), payer: payer.publicKey() };
      const tx = await contract.cancel(args);
      tx.result.unwrap();
      if (dryRun) result = { simulated: true, escrowId: args.escrow_id };
      else { const sent = assertTransactionSucceeded(await tx.signAndSend()); result = { escrowId: args.escrow_id, txHash: sent.sendTransactionResponse?.hash }; }
      break;
    }
    case "release":
    case "refund": {
      const caller = localSigner!;
      const args = { escrow_id: BigInt(required(options, "escrow-id")), caller: caller.publicKey() };
      const tx = options.command === "release" ? await contract.release(args) : await contract.refund(args);
      tx.result.unwrap();
      if (dryRun) result = { simulated: true, escrowId: args.escrow_id };
      else { const sent = assertTransactionSucceeded(await tx.signAndSend()); result = { escrowId: args.escrow_id, txHash: sent.sendTransactionResponse?.hash }; }
      break;
    }
    case "list": {
      if (!options.flags.has("from-events")) throw new Error("list requires --from-events");
      const server = createRpcServer(rpcUrl);
      const latestLedger = await server.getLatestLedger();
      const response = await server.getEvents({
        startLedger: Number(options.values["start-ledger"] ?? Math.max(1, latestLedger.sequence - 9_999)),
        filters: [{ type: "contract", contractIds: [contractId] }],
        limit: Number(options.values.limit ?? 100),
      });
      result = response.events;
      break;
    }
    case "info": {
      const reader = new EscrowClient({ contractId, rpcUrl, networkPassphrase, allowMainnet: options.flags.has("allow-mainnet") });
      const info = await collectInfo(
        {
          getContractVersion: () => reader.getContractVersion(),
          isPaused: () => reader.isPaused(),
          getPauseAdmin: () => reader.getPauseAdmin(),
          getAllowedTokens: () => reader.getAllowedTokens(),
          getNextEscrowId: async () => (await contract.next_escrow_id()).result,
        },
        { contractId, networkPassphrase },
      );
      output(json ? info : formatInfo(info), json, log);
      return;
    }
    case "check-solvency": {
      const tokens = (options.values.tokens ?? "")
        .split(",")
        .map((token) => token.trim())
        .filter((token) => token.length > 0);
      if (tokens.length === 0) throw new Error("check-solvency requires --tokens (comma-separated contract addresses)");
      const report = await checkSolvencyFn({
        contractId,
        tokens,
        rpcUrl,
        networkPassphrase,
        allowMainnet: options.flags.has("allow-mainnet"),
        ...(options.values["from-ledger"] ? { fromLedger: Number(options.values["from-ledger"]) } : {}),
      });
      if (!report.solvent) setExitCode(1);
      if (format === "prometheus") {
        outStream.write(formatSolvencyPrometheus(report));
        return;
      }
      result = json
        ? {
            contractId: report.contractId,
            solvent: report.solvent,
            tokens: report.tokens.map((entry) => ({
              token: entry.token,
              balance: entry.balance,
              liabilities: entry.liabilities,
              solvent: entry.solvent,
              source: entry.source,
            })),
            shortfalls: report.shortfalls.map((entry) => ({ token: entry.token, shortfall: entry.shortfall })),
          }
        : await formatSolvencyText(report, { tokenInfoSource, warn });
      break;
    }
    default: throw new Error(`Unknown command: ${options.command}`);
  }
  output(result, json, log);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  run().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
