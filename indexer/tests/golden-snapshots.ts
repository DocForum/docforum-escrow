import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { SorobanEvent } from "@subql/types-stellar";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const SNAPSHOTS_DIR = path.resolve(THIS_DIR, "../../contracts/escrow/test_snapshots");

type SnapshotScVal =
  | "void"
  | { bool: boolean }
  | { u32: number }
  | { i32: number }
  | { u64: string }
  | { i64: string }
  | { u128: string }
  | { i128: string }
  | { symbol: string }
  | { string: string }
  | { bytes: string }
  | { address: string }
  | { vec: SnapshotScVal[] }
  | { map: Array<{ key: SnapshotScVal; val: SnapshotScVal }> };

interface SnapshotEventRecord {
  failed_call?: boolean;
  event?: {
    contract_id?: string;
    type_?: string;
    body?: {
      v0?: {
        topics?: SnapshotScVal[];
        data?: SnapshotScVal;
      };
    };
  };
}

/**
 * Extracts only the top-level `"events"` array from a Soroban test snapshot
 * without parsing the much larger `auth` and `ledger` sections.
 */
function parseEventsSection(raw: string, filename: string): SnapshotEventRecord[] {
  const keyMatch = raw.match(/\n  "events":\s*(\[)/);
  if (!keyMatch || keyMatch.index === undefined) {
    throw new Error(`Snapshot ${filename} does not contain a top-level "events" array.`);
  }
  const arrayStart = keyMatch.index + keyMatch[0].length - 1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = arrayStart; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return JSON.parse(raw.slice(arrayStart, i + 1)) as SnapshotEventRecord[];
      }
    }
  }
  throw new Error(`Snapshot ${filename} has an unterminated "events" array.`);
}

/**
 * Finds Stellar Asset Contract addresses in the snapshot text without JSON-parsing
 * the ledger entries, so token `transfer`/`mint` events emitted alongside escrow
 * events are excluded without filtering by topic name.
 */
function findStellarAssetContracts(raw: string): Set<string> {
  const tokenContracts = new Set<string>();
  const pattern = /"contract":\s*"(C[A-Z0-9]{55})"[\s\S]{0,250}?"executable":\s*"stellar_asset"/g;
  for (const match of raw.matchAll(pattern)) {
    tokenContracts.add(match[1]);
  }
  return tokenContracts;
}

/** Converts one Soroban test-snapshot ScVal JSON node to a real `xdr.ScVal`. */
export function snapshotScValToXdr(node: SnapshotScVal): xdr.ScVal {
  if (node === "void") return xdr.ScVal.scvVoid();
  if ("bool" in node) return xdr.ScVal.scvBool(node.bool);
  if ("u32" in node) return xdr.ScVal.scvU32(node.u32);
  if ("i32" in node) return xdr.ScVal.scvI32(node.i32);
  if ("u64" in node) return nativeToScVal(BigInt(node.u64), { type: "u64" });
  if ("i64" in node) return nativeToScVal(BigInt(node.i64), { type: "i64" });
  if ("u128" in node) return nativeToScVal(BigInt(node.u128), { type: "u128" });
  if ("i128" in node) return nativeToScVal(BigInt(node.i128), { type: "i128" });
  if ("symbol" in node) return xdr.ScVal.scvSymbol(node.symbol);
  if ("string" in node) return nativeToScVal(node.string, { type: "string" });
  if ("bytes" in node) return xdr.ScVal.scvBytes(Buffer.from(node.bytes, "hex"));
  if ("address" in node) return Address.fromString(node.address).toScVal();
  if ("vec" in node) return xdr.ScVal.scvVec(node.vec.map(snapshotScValToXdr));
  if ("map" in node) {
    return xdr.ScVal.scvMap(
      node.map.map(
        (entry) =>
          new xdr.ScMapEntry({
            key: snapshotScValToXdr(entry.key),
            val: snapshotScValToXdr(entry.val),
          }),
      ),
    );
  }
  throw new Error(`Unsupported Soroban snapshot ScVal shape: ${JSON.stringify(node)}`);
}

export interface LoadSnapshotOptions {
  ledger?: number;
  ledgerClosedAt?: string;
}

/**
 * Reads only the `events` section of a committed Soroban contract snapshot and
 * converts every non-token escrow contract event into the `SorobanEvent` shape
 * that `handleEscrowEvent` receives from SubQuery.
 */
export function loadSnapshotEvents(
  filename: string,
  options: LoadSnapshotOptions = {},
): SorobanEvent[] {
  const ledger = options.ledger ?? 200;
  const ledgerClosedAt = options.ledgerClosedAt ?? "2026-01-01T00:00:00Z";
  const fullPath = path.join(SNAPSHOTS_DIR, filename);
  const raw = readFileSync(fullPath, "utf8");
  const tokenContracts = findStellarAssetContracts(raw);
  const records = parseEventsSection(raw, filename);

  const out: SorobanEvent[] = [];
  records.forEach((record, index) => {
    if (record.failed_call) return;
    const ev = record.event;
    if (!ev || ev.type_ !== "contract" || !ev.contract_id) return;
    if (tokenContracts.has(ev.contract_id)) return;
    const v0 = ev.body?.v0;
    if (!v0 || !Array.isArray(v0.topics) || v0.data === undefined) return;

    out.push({
      type: "contract",
      contractId: ev.contract_id,
      topic: v0.topics.map(snapshotScValToXdr),
      value: snapshotScValToXdr(v0.data),
      txHash: `snapshot-${filename}-${ledger}`,
      id: `${ledger}-${index}`,
      ledgerClosedAt,
      ledger: { sequence: ledger },
    } as unknown as SorobanEvent);
  });

  return out;
}

/** Lists all committed `golden_*_event.1.json` snapshot filenames in deterministic order. */
export function listGoldenEventSnapshots(): string[] {
  return readdirSync(SNAPSHOTS_DIR)
    .filter((name) => /^golden_.*_event\.1\.json$/.test(name))
    .sort();
}

/** Extracts the first topic symbol/string from a `SorobanEvent`. */
export function firstTopicOf(event: SorobanEvent): string {
  const first = event.topic[0];
  if (!first) return "";
  return String(scValToNative(first));
}

/**
 * Verifies that every event emitted in a golden snapshot uses a topic that the
 * indexer either subscribes to (`indexer/project.ts`) or explicitly ignores.
 * Throws a clear error naming any unsubscribed topic so new contract events
 * cannot be missed silently.
 */
export function assertAllGoldenTopicsAccountedFor(
  snapshots: ReadonlyArray<{ filename: string; events: readonly SorobanEvent[] }>,
  subscribedTopics: readonly string[],
  ignoredTopics: Readonly<Record<string, string>>,
): void {
  const subscribed = new Set(subscribedTopics);
  const missing: Array<{ filename: string; topic: string }> = [];

  for (const { filename, events } of snapshots) {
    if (events.length === 0) {
      throw new Error(`Golden snapshot ${filename} emitted no escrow contract events.`);
    }
    for (const ev of events) {
      const topic = firstTopicOf(ev);
      if (!subscribed.has(topic) && !(topic in ignoredTopics)) {
        missing.push({ filename, topic });
      }
    }
  }

  if (missing.length > 0) {
    const details = missing.map((m) => `  - ${m.filename}: topic "${m.topic}"`).join("\n");
    throw new Error(
      `Found golden event snapshot(s) for contract topic(s) the indexer does not subscribe to:\n` +
        `${details}\n` +
        `Either subscribe to the topic in indexer/src/topics.ts (wired into indexer/project.ts ` +
        `and indexer/src/mappings/index.ts), or document why it is skipped in DELIBERATELY_IGNORED_TOPICS.`,
    );
  }
}
