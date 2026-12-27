import type { Escrow } from "../../sdk/src/index.js";
import { TESTNET_NETWORK_PASSPHRASE } from "./inputs.js";

/** JSON for the `escrow` output: bigints become strings, which JSON cannot hold natively. */
export function escrowToJson(escrow: Escrow | null): string {
  return JSON.stringify(escrow, (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value));
}

/** A block-explorer link for a transaction, for the networks that have one. */
export function explorerTxUrl(networkPassphrase: string, txHash: string): string | undefined {
  if (networkPassphrase !== TESTNET_NETWORK_PASSPHRASE) return undefined;
  return `https://stellar.expert/explorer/testnet/tx/${txHash}`;
}

export interface SummaryData {
  mode: string;
  networkPassphrase: string;
  escrowId?: bigint | string;
  status?: string;
  txHash?: string;
  /** show mode only; `null` means the record was reclaimed and only the status is known. */
  escrow?: Escrow | null;
  /** Opt-in: condition-ref may hold an internal id, so it is off by default. */
  includeConditionRef?: boolean;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function code(value: string): string {
  return `\`${cell(value)}\``;
}

function unixTime(value: bigint): string {
  const millis = Number(value) * 1000;
  const date = new Date(millis);
  const iso = Number.isNaN(date.getTime()) ? "out of range" : date.toISOString();
  return `${value.toString()} (${iso})`;
}

/**
 * Markdown for the job summary. Addresses are public on-chain data, but
 * condition-ref is left out unless the workflow opted in, and nothing here
 * ever sees the signer secret.
 */
export function summaryMarkdown(data: SummaryData): string {
  const rows: Array<[string, string]> = [["Mode", code(data.mode)]];
  if (data.escrowId !== undefined) rows.push(["Escrow id", code(data.escrowId.toString())]);
  if (data.status !== undefined) rows.push(["Status", code(data.status)]);
  if (data.txHash !== undefined) {
    const url = explorerTxUrl(data.networkPassphrase, data.txHash);
    rows.push(["Transaction", url ? `[${cell(data.txHash)}](${url})` : code(data.txHash)]);
  }

  const escrow = data.escrow;
  if (escrow) {
    rows.push(["Payer", code(escrow.payer)]);
    rows.push(["Payee", code(escrow.payee)]);
    rows.push(["Token", code(escrow.token)]);
    rows.push(["Amount", code(escrow.amount.toString())]);
    rows.push([`Releasers (${escrow.threshold} required)`, escrow.releasers.map(code).join(", ")]);
    rows.push(["Refund to", code(escrow.refundTo)]);
    if (escrow.feeRecipient !== undefined) rows.push(["Fee", `${code(escrow.feeRecipient)} (${escrow.feeBps ?? 0} bps)`]);
    rows.push(["Refund after", escrow.refundAfter !== undefined ? unixTime(escrow.refundAfter) : "none"]);
    rows.push(["Release not before", escrow.releaseNotBefore !== undefined ? unixTime(escrow.releaseNotBefore) : "none"]);
    if (data.includeConditionRef) rows.push(["Condition ref", code(escrow.conditionRef)]);
  }

  const lines = ["### DocForum Escrow", "", "| | |", "|---|---|", ...rows.map(([label, value]) => `| ${label} | ${value} |`)];
  if (data.escrow === null) {
    lines.push("", "The escrow record was reclaimed after settlement; only its status is still stored.");
  }
  return `${lines.join("\n")}\n`;
}
