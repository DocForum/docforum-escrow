#!/usr/bin/env node
// Issue #333: the SDK mirrors several contract limits by hand. The contract
// source is the source of truth; this check fails CI when a mirrored constant
// drifts, disappears, or exists on only one side.
//
// Contract side: `pub const NAME: type = value;` in contracts/escrow/src/*.rs.
// TS SDK side:    `export const NAME = value;` in sdk/src/*.ts.
// Python SDK side: `NAME = value` module constants in sdk-python/src/docforum_escrow/*.py.
//
// Run from anywhere: `node scripts/check-sdk-constants.mjs`.
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative as relativePath } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Contract constant → the SDK constant that must carry the same value.
 * Add an entry whenever the SDK starts mirroring another contract limit; the
 * last check below refuses an SDK constant that shadows a contract constant
 * without being listed here.
 */
const MIRRORED = [
  { contract: "MAX_RELEASERS", name: "MAX_RELEASERS" },
  { contract: "MAX_CONDITION_REF_LEN", name: "MAX_CONDITION_REF_LENGTH" },
  { contract: "MAX_BATCH_SIZE", name: "MAX_BATCH_SIZE" },
  { contract: "MAX_SETTLE_OPS", name: "MAX_SETTLE_OPS" },
  { contract: "MAX_FEE_BPS", name: "MAX_FEE_BPS" },
];

/**
 * Contract constant → the Python SDK constant that must carry the same value.
 * The Python SDK mirrors MAX_RELEASERS and MAX_GET_ESCROWS (client.py) and
 * MAX_CONDITION_REF_LEN (scval.py). The Go SDK's limits are covered by a
 * separate Go-side test, so they are intentionally not listed here.
 */
const MIRRORED_PYTHON = [
  { contract: "MAX_RELEASERS", name: "MAX_RELEASERS" },
  { contract: "MAX_GET_ESCROWS", name: "MAX_GET_ESCROWS" },
  { contract: "MAX_BATCH_SIZE", name: "MAX_BATCH_SIZE" },
  { contract: "MAX_SETTLE_OPS", name: "MAX_SETTLE_OPS" },
  { contract: "MAX_CONDITION_REF_LEN", name: "MAX_CONDITION_REF_LEN" },
];

function sourceFiles(directory, extension) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path, extension);
    return entry.name.endsWith(extension) ? [path] : [];
  });
}

const relative = (path) => relativePath(root, path);

/** Parses a Rust numeric literal (`16`, `1_000`, `12u32`) or returns `undefined`. */
export function numericValue(raw) {
  const literal = raw.trim().replace(/\/\/.*$/s, "").trim();
  const plain = literal.replaceAll("_", "");
  if (/^\d+$/.test(plain)) return Number(plain);
  // A suffixed literal such as `12u32` is still a plain number.
  const suffixed = /^(\d+)(?:u\d+|i\d+)$/.exec(plain);
  return suffixed ? Number(suffixed[1]) : undefined;
}

/** Parses `pub const NAME: type = value;` entries from Rust source text. */
export function parseContractConstantsFromSource(source, file) {
  const constants = new Map();
  const pattern = /pub const ([A-Z][A-Z0-9_]*)\s*:\s*([^=]+?)\s*=\s*([^;]+);/g;
  for (const match of source.matchAll(pattern)) {
    constants.set(match[1], {
      value: numericValue(match[3]),
      raw: match[3].trim(),
      file,
    });
  }
  return constants;
}

/** Parses `export const NAME = value;` entries from TypeScript source text. */
export function parseSdkConstantsFromSource(source, file) {
  const constants = new Map();
  const pattern = /export const ([A-Z][A-Z0-9_]*)(?:\s*:\s*[^=]+)?\s*=\s*([0-9][0-9_]*)\b/g;
  for (const match of source.matchAll(pattern)) {
    constants.set(match[1], {
      value: Number(match[2].replaceAll("_", "")),
      raw: match[2],
      file,
    });
  }
  return constants;
}

/**
 * Parses module-level `NAME = value` numeric constants from Python source
 * text. Only top-level (unindented) assignments are matched, so class or
 * function locals are ignored. Numeric literals may use underscores (`1_000`).
 */
export function parsePythonConstantsFromSource(source, file) {
  const constants = new Map();
  const pattern = /^([A-Z][A-Z0-9_]*)\s*=\s*([0-9][0-9_]*)\s*(?:#.*)?$/gm;
  for (const match of source.matchAll(pattern)) {
    constants.set(match[1], {
      value: Number(match[2].replaceAll("_", "")),
      raw: match[2],
      file,
    });
  }
  return constants;
}

function parseContractConstants() {
  const constants = new Map();
  for (const file of sourceFiles(join(root, "contracts/escrow/src"), ".rs")) {
    for (const [name, value] of parseContractConstantsFromSource(readFileSync(file, "utf8"), relative(file))) {
      constants.set(name, value);
    }
  }
  return constants;
}

function parseSdkConstants() {
  const constants = new Map();
  for (const file of sourceFiles(join(root, "sdk/src"), ".ts")) {
    for (const [name, value] of parseSdkConstantsFromSource(readFileSync(file, "utf8"), relative(file))) {
      constants.set(name, value);
    }
  }
  return constants;
}

function parsePythonConstants() {
  const constants = new Map();
  for (const file of sourceFiles(join(root, "sdk-python/src/docforum_escrow"), ".py")) {
    for (const [name, value] of parsePythonConstantsFromSource(readFileSync(file, "utf8"), relative(file))) {
      constants.set(name, value);
    }
  }
  return constants;
}

/**
 * Runs the mirror check for one SDK (TypeScript or Python). `mirrored` is the
 * table of { contract, name } pairs; `contract` and `parsed` are the constant
 * maps; `kind` labels errors (e.g. "sdk/src" or "sdk-python"). Returns the
 * list of failure messages.
 */
function checkMirrored({ mirrored, contract, parsed, kind }) {
  const failures = [];
  for (const { contract: contractName, name } of mirrored) {
    const contractConstant = contract.get(contractName);
    const sdkConstant = parsed.get(name);
    if (!contractConstant) {
      failures.push(`contract constant ${contractName} is missing from contracts/escrow/src/`);
      continue;
    }
    if (contractConstant.value === undefined) {
      failures.push(
        `${contractConstant.file}: ${contractName} = ${contractConstant.raw} is not a numeric literal this check can read`,
      );
      continue;
    }
    if (!sdkConstant) {
      failures.push(`${kind}: ${name} is missing; it must mirror contract ${contractName}`);
      continue;
    }
    if (sdkConstant.value !== contractConstant.value) {
      failures.push(
        `${sdkConstant.file}: ${name} = ${sdkConstant.raw} does not match ${contractConstant.file}: ${contractName} = ${contractConstant.raw}`,
      );
      continue;
    }
    console.log(`  ok  ${contractName} = ${contractConstant.value} (${kind}: ${name})`);
  }
  return failures;
}

/**
 * Returns failures for constants in `parsed` that shadow a contract constant
 * name but are not listed in the mirror table. `mapped` is the set of names
 * (both contract and SDK sides) that are already covered by the table.
 */
export function shadowingFailures({ contract, parsed, mapped, table }) {
  const failures = [];
  for (const [name, constant] of parsed) {
    if (!contract.has(name) || mapped.has(name)) continue;
    failures.push(
      `${constant.file}: ${name} mirrors contract ${name} but is not in ${table} in scripts/check-sdk-constants.mjs`,
    );
  }
  return failures;
}

function run() {
  const contract = parseContractConstants();
  const sdk = parseSdkConstants();
  const python = parsePythonConstants();
  const failures = [];

  failures.push(
    ...checkMirrored({ mirrored: MIRRORED, contract, parsed: sdk, kind: "sdk/src" }),
  );
  failures.push(
    ...checkMirrored({ mirrored: MIRRORED_PYTHON, contract, parsed: python, kind: "sdk-python" }),
  );

  // An SDK constant that shadows a contract constant must be in the table
  // above, so a newly mirrored limit cannot go unchecked. Aliases (e.g.
  // MAX_CONDITION_REF_LENGTH) are matched through the table instead.
  const mappedTs = new Set(MIRRORED.flatMap((entry) => [entry.contract, entry.name]));
  failures.push(
    ...shadowingFailures({ contract, parsed: sdk, mapped: mappedTs, table: "MIRRORED" }),
  );

  // Same guard for the Python SDK.
  const mappedPy = new Set(MIRRORED_PYTHON.flatMap((entry) => [entry.contract, entry.name]));
  failures.push(
    ...shadowingFailures({ contract, parsed: python, mapped: mappedPy, table: "MIRRORED_PYTHON" }),
  );

  if (failures.length > 0) {
    for (const failure of failures) console.error(`::error::${failure}`);
    console.error(`check-sdk-constants: ${failures.length} mismatch(es) between the SDK(s) and the contract.`);
    process.exit(1);
  }

  console.log(
    `check-sdk-constants: all ${MIRRORED.length + MIRRORED_PYTHON.length} mirrored constants match contracts/escrow/src/.`,
  );
}

// Run only when invoked as a script, not when imported by the test file.
const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  run();
}

export { run, checkMirrored, MIRRORED, MIRRORED_PYTHON };
