#!/usr/bin/env node
// Validates the `--token-caps` value of scripts/deploy and prints it
// normalized. Caps can't be changed after deployment, so a typo has to fail
// before anything is uploaded.
//
// Usage: node scripts/token-caps.mjs '<json array>'
import path from "node:path";
import { fileURLToPath } from "node:url";

const I128_MAX = (1n << 127n) - 1n;

/** Parses the argument into the constructor's `{ token, max_amount }` entries. */
export function parseTokenCaps(text) {
  let caps;
  try {
    caps = JSON.parse(text);
  } catch (error) {
    throw new Error(`token caps are not valid JSON: ${error.message}`);
  }
  if (!Array.isArray(caps)) throw new Error("token caps must be a JSON array");
  const seen = new Set();
  return caps.map((cap, index) => {
    const at = `token cap ${index + 1}`;
    if (cap === null || typeof cap !== "object" || Array.isArray(cap)) {
      throw new Error(`${at} must be an object`);
    }
    const unknown = Object.keys(cap).filter((key) => key !== "token" && key !== "max_amount");
    if (unknown.length > 0) throw new Error(`${at} has unknown field "${unknown[0]}"`);
    const { token, max_amount: maxAmount } = cap;
    if (typeof token !== "string" || !/^C[A-Z2-7]{55}$/.test(token)) {
      throw new Error(`${at} needs a token contract address (C...)`);
    }
    // A JSON number above 2^53 would be rounded without a warning.
    if (typeof maxAmount !== "string" || !/^\d+$/.test(maxAmount)) {
      throw new Error(`${at} needs max_amount as a quoted whole number, for example "1000"`);
    }
    if (BigInt(maxAmount) > I128_MAX) throw new Error(`${at} is larger than an i128`);
    // The contract uses the first entry, so a second one would be ignored.
    if (seen.has(token)) throw new Error(`${at} repeats token ${token}`);
    seen.add(token);
    return { token, max_amount: maxAmount };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(parseTokenCaps(process.argv[2] ?? "")));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
