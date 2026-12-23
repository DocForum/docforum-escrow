#!/usr/bin/env node
// Fails when a contract WASM is too big to upload to the Stellar network.
//
// The network rejects a contract over its `contractMaxSizeBytes` setting with
// a bare `TxFailed`, which says nothing about size. Doc comments (`///`) on
// exported functions and types are stored in the WASM too, so a PR can cross
// the limit without adding much code.
//
// Usage: node scripts/check-wasm-size.mjs <file.wasm>
import { appendFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Mainnet and testnet `contractMaxSizeBytes`: 128 KiB. */
export const MAX_WASM_BYTES = 131_072;
/** Below this much room, the check still passes but warns. */
export const WARN_SPARE_BYTES = 2_048;

const format = (n) => n.toLocaleString('en-US');

export function checkSize(size) {
  const spare = MAX_WASM_BYTES - size;
  if (spare < 0) {
    return {
      level: 'error',
      message:
        `Contract WASM is ${format(size)} bytes, ${format(-spare)} over the ${format(MAX_WASM_BYTES)}-byte network limit, so it cannot be uploaded. ` +
        'Doc comments on exported functions and types count: shorten them, use `//`, or mark types that callers never pass or receive `#[contracttype(export = false)]`.',
    };
  }
  return {
    level: spare < WARN_SPARE_BYTES ? 'warning' : 'notice',
    message: `Contract WASM is ${format(size)} bytes, ${format(spare)} under the ${format(MAX_WASM_BYTES)}-byte network limit.`,
  };
}

function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node scripts/check-wasm-size.mjs <file.wasm>');
    process.exit(2);
  }
  const { level, message } = checkSize(statSync(file).size);
  console.log(process.env.GITHUB_ACTIONS ? `::${level} title=Contract size::${message}` : `${level}: ${message}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`);
  if (level === 'error') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
