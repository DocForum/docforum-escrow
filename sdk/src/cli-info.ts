import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SUPPORTED_CONTRACT_VERSIONS, isSupportedContractVersion } from "./contract-version.js";
import { MISSING_FUNCTION_ERROR } from "./internal.js";

/** The read-only calls `info` needs; `EscrowClient` plus one generated-client read satisfy it. */
export interface InfoSource {
  getContractVersion(): Promise<string | null>;
  isPaused(): Promise<boolean>;
  getPauseAdmin(): Promise<string | undefined>;
  getAllowedTokens(): Promise<string[]>;
  getNextEscrowId(): Promise<bigint>;
}

/**
 * What `docforum-escrow info` reports. A value the deployment cannot answer
 * (an older contract without that function) is the string `"unknown"` rather
 * than an error. `allowedTokens: []` means the allowlist is open (any token).
 */
export interface ContractInfo {
  contractId: string;
  networkPassphrase: string;
  contractVersion: string;
  supportedVersions: { minInclusive: string; maxExclusive: string };
  paused: boolean | "unknown";
  pauseAdmin: string;
  allowedTokens: string[] | "unknown";
  nextEscrowId: string;
  warnings: string[];
}

const UNKNOWN = "unknown";
const NONE = "none";

/** Runs one read; a missing contract function reads as `undefined` (unknown), any other failure propagates. */
async function tolerant<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (MISSING_FUNCTION_ERROR.test(message)) return undefined;
    throw error;
  }
}

/** Reads every `info` field. Needs no signer and never submits a transaction. */
export async function collectInfo(
  source: InfoSource,
  target: { contractId: string; networkPassphrase: string },
): Promise<ContractInfo> {
  const version = await tolerant(() => source.getContractVersion());
  const paused = await tolerant(() => source.isPaused());
  const admin = paused === undefined ? undefined : await tolerant(() => source.getPauseAdmin());
  const tokens = await tolerant(() => source.getAllowedTokens());
  const nextId = await tolerant(() => source.getNextEscrowId());

  const { minInclusive, maxExclusive } = SUPPORTED_CONTRACT_VERSIONS;
  const warnings: string[] = [];
  const contractVersion = version ?? UNKNOWN;
  if (version === null || version === undefined) {
    warnings.push(
      `Contract version is unknown (no version() function); this SDK supports >=${minInclusive} <${maxExclusive}, so compatibility cannot be confirmed.`,
    );
  } else if (!isSupportedContractVersion(version)) {
    warnings.push(`Contract version ${version} is outside this SDK's supported range (>=${minInclusive} <${maxExclusive}).`);
  }
  return {
    contractId: target.contractId,
    networkPassphrase: target.networkPassphrase,
    contractVersion,
    supportedVersions: { minInclusive, maxExclusive },
    paused: paused ?? UNKNOWN,
    pauseAdmin: paused === undefined ? UNKNOWN : (admin ?? NONE),
    allowedTokens: tokens ?? UNKNOWN,
    nextEscrowId: nextId === undefined ? UNKNOWN : nextId.toString(),
    warnings,
  };
}

/** Human-readable `info` output, one field per line, warnings last. */
export function formatInfo(info: ContractInfo): string {
  const tokens =
    info.allowedTokens === UNKNOWN
      ? UNKNOWN
      : info.allowedTokens.length === 0
        ? "any token"
        : info.allowedTokens.join(", ");
  const paused = info.paused === UNKNOWN ? UNKNOWN : info.paused ? "yes" : "no";
  const lines = [
    `Contract:          ${info.contractId}`,
    `Network:           ${info.networkPassphrase}`,
    `Contract version:  ${info.contractVersion}`,
    `SDK supports:      >=${info.supportedVersions.minInclusive} <${info.supportedVersions.maxExclusive}`,
    `Paused:            ${paused}`,
    `Pause admin:       ${info.pauseAdmin}`,
    `Allowed tokens:    ${tokens}`,
    `Next escrow id:    ${info.nextEscrowId}`,
    ...info.warnings.map((warning) => `Warning: ${warning}`),
  ];
  return lines.join("\n");
}

/**
 * The SDK package version, read from the nearest `package.json` named
 * `@docforum/escrow-sdk` above this module. Works from `src/` (tests) and
 * from the built `dist/esm/` alike, and needs no contract id.
 */
export function readSdkVersion(fromDir: string = dirname(fileURLToPath(import.meta.url))): string {
  let dir = fromDir;
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = join(dir, "package.json");
    if (existsSync(candidate)) {
      const pkg = JSON.parse(readFileSync(candidate, "utf8")) as { name?: string; version?: string };
      if (pkg.name === "@docforum/escrow-sdk" && pkg.version) return pkg.version;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return UNKNOWN;
}
