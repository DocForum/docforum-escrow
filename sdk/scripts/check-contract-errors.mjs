import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const contractSource = readFileSync(resolve(root, "contracts/escrow/src/errors.rs"), "utf8");
const enumMatch = contractSource.match(/pub enum Error\s*\{([\s\S]*?)\n\}/);
if (!enumMatch) throw new Error("Could not find `pub enum Error` in the contract source");

const FALLBACK_MEANINGS = {
  NotFound: "The requested escrow ID does not exist.",
  InvalidAmount: "The amount is zero, negative, or otherwise invalid for the call.",
  Unauthorized: "The caller is not authorized to perform this action.",
  NotFunded: "The escrow is not in the Funded state.",
  Overflow: "An arithmetic operation overflowed.",
  AcceptanceRequired: "The payee must accept the escrow before it can be released.",
  AcceptanceNotConfigured: "Acceptance was called on an escrow that does not require acceptance.",
  AlreadyAccepted: "The payee has already accepted this escrow.",
  InvalidPayeeList: "The multi-payee split list is empty or malformed.",
  TooManyPayees: "The multi-payee split list exceeds the maximum allowed payees.",
  DuplicatePayee: "The same payee address appeared more than once in a split list.",
  InvalidBasisPoints: "Split basis points are invalid or do not sum to 10,000.",
  SplitAmountOverflow: "Computing a multi-payee split amount overflowed.",
};

// Accurate retry guidance per contract error name. Leave unknown future codes
// blank rather than guessing.
const RETRY_GUIDANCE = {
  NotFound: "No",
  InvalidAmount: "No",
  Unauthorized: "No",
  NotFunded: "No",
  InvalidRefundAfter: "No",
  BalanceMismatch: "No",
  ConditionRefTooLong: "No",
  DisallowedToken: "No",
  CallbackFailed: "Yes, after fixing the payee callback",
  Overflow: "No",
  InvalidThreshold: "No",
  TooManyReleasers: "No",
  ThresholdNotMet: "Yes, with enough distinct approvals",
  DuplicateApprover: "No",
  DuplicateReleaser: "No",
  AcceptanceRequired: "Yes, after payee accepts",
  AcceptanceNotConfigured: "No",
  AlreadyAccepted: "No",
  InvalidRefundTo: "No",
  InvalidReleaseNotBefore: "No",
  ReleaseTooEarly: "Yes, after release_not_before",
  InvalidReleaser: "No",
  BatchTooLarge: "No",
  NotPooled: "No",
  FundingDeadlinePassed: "No",
  FundingTargetReached: "No",
  FundingIncomplete: "Yes, once funding target is met",
  RefundNotOpen: "Yes, after funding deadline (if target missed)",
  AlreadyRefunded: "No",
  NoContribution: "No",
  NotSupportedForPooled: "No",
  InvalidFundingDeadline: "No",
  InvalidFee: "No",
  Undeliverable: "Yes, after recipient is fixed (or refund)",
  InvalidNewPayee: "No",
  Paused: "Yes, after contract is unpaused",
  AlreadyPaused: "No",
  NotPaused: "No",
  InvalidPayeeList: "No",
  TooManyPayees: "No",
  DuplicatePayee: "No",
  InvalidBasisPoints: "No",
  SplitAmountOverflow: "No",
  InvalidRefundExtension: "No",
  PoolInsufficient: "Yes, once balance covers payout",
  NotStreamed: "No",
  InvalidVestingSchedule: "No",
  NothingToWithdraw: "Yes, after more tokens vest",
  StreamTopUpUnsupported: "No",
  InvalidSettlementAmount: "No",
  SettlementNotSupported: "No",
  AttesterNotConfigured: "No",
  ScheduleTooEarly: "Yes, once next period is due",
  ScheduleComplete: "No",
  ScheduleCancelled: "No",
  AllowanceExhausted: "Yes, after payer approves allowance",
  InvalidSchedule: "No",
  DuplicateConditionRef: "No",
  InvalidReleaseDeadline: "No",
  NotMilestone: "No",
  InvalidMilestoneSchedule: "No",
  InvalidMilestoneIndex: "No",
  MilestoneAlreadyReleased: "No",
  MilestoneTopUpUnsupported: "No",
  MigrationNotAllowed: "No",
  MigrationInvalidSource: "No",
  SplitPayeeTransferUnsupported: "No",
  TokenCapExceeded: "No",
};

function parseEnumEntries(enumBody) {
  const entries = [];
  let docLines = [];

  for (const rawLine of enumBody.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("///")) {
      docLines.push(trimmed.replace(/^\/\/\/\s?/, ""));
      continue;
    }
    if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("#[")) {
      continue;
    }

    const variantMatch = trimmed.match(/^([A-Z][A-Za-z0-9_]*)\s*=\s*(\d+)\s*,/);
    if (variantMatch) {
      const name = variantMatch[1];
      const code = Number(variantMatch[2]);
      const doc = docLines.join(" ").replace(/\s+/g, " ").trim();
      entries.push({ code, name, doc });
    }
    docLines = [];
  }

  return entries;
}

function parseSdkErrorClasses(errorsTsSource) {
  const map = new Map();
  const matches = errorsTsSource.matchAll(
    /export\s+const\s+([A-Za-z0-9_]+)\s*=\s*contractErrorClass\(\s*"([A-Za-z0-9_]+)"/g,
  );
  for (const [, className, variantName] of matches) {
    map.set(variantName, className);
  }
  return map;
}

function escapeCell(text) {
  return text.replace(/\|/g, "\\|").trim();
}

const entries = parseEnumEntries(enumMatch[1]);
if (entries.length === 0) throw new Error("No explicitly numbered contract errors found");
const codes = entries.map((e) => e.code);
if (new Set(codes).size !== codes.length) throw new Error("Duplicate contract error code found");

const generatedTs =
  `// Generated from contracts/escrow/src/errors.rs by sdk/scripts/check-contract-errors.mjs. Do not edit.\n` +
  `export const CONTRACT_ERROR_NAMES = {\n${entries.map(({ code, name }) => `  ${code}: "${name}",`).join("\n")}\n` +
  `} as const;\n`;

const sdkErrorsSource = readFileSync(resolve(root, "sdk/src/errors.ts"), "utf8");
const sdkClassByVariant = parseSdkErrorClasses(sdkErrorsSource);

const sortedEntries = [...entries].sort((a, b) => a.code - b.code);
const tableRows = sortedEntries.map(({ code, name, doc }) => {
  const sdkClass = sdkClassByVariant.get(name) ?? "ContractError";
  const meaning = escapeCell(doc || FALLBACK_MEANINGS[name] || "");
  const retry = escapeCell(RETRY_GUIDANCE[name] ?? "");
  return `| ${code} | \`${name}\` | \`${sdkClass}\` | ${meaning} | ${retry} |`;
});

const BEGIN_MARKER = "<!-- BEGIN GENERATED CONTRACT ERRORS -->";
const END_MARKER = "<!-- END GENERATED CONTRACT ERRORS -->";
const generatedDocBlock =
  `${BEGIN_MARKER}\n` +
  `| Code | Contract name | SDK class | Meaning | Retry? |\n` +
  `|---|---|---|---|---|\n` +
  `${tableRows.join("\n")}\n` +
  `${END_MARKER}`;

const tsOutput = resolve(root, "sdk/src/contract-errors.generated.ts");
const docOutput = resolve(root, "docs/sdk-errors.md");
const checkOnly = process.argv.includes("--check");

let currentTs = "";
try {
  currentTs = readFileSync(tsOutput, "utf8");
} catch {
  /* generated on first run */
}

const currentDoc = readFileSync(docOutput, "utf8");
const markerPattern = new RegExp(`${BEGIN_MARKER}[\\s\\S]*?${END_MARKER}`);
if (!markerPattern.test(currentDoc)) {
  throw new Error(
    `docs/sdk-errors.md is missing the ${BEGIN_MARKER} ... ${END_MARKER} markers.`,
  );
}
const expectedDoc = currentDoc.replace(markerPattern, generatedDocBlock);

const normalizeEol = (text) => text.replace(/\r\n/g, "\n");

const tsUpToDate = normalizeEol(currentTs) === generatedTs;
const docUpToDate = normalizeEol(currentDoc) === normalizeEol(expectedDoc);

if (tsUpToDate && docUpToDate) {
  console.log("Contract error mapping and docs/sdk-errors.md table are up to date.");
} else if (checkOnly) {
  if (!tsUpToDate) {
    console.error(
      "Contract error mapping drift detected in sdk/src/contract-errors.generated.ts.",
    );
  }
  if (!docUpToDate) {
    console.error("Contract error table drift detected in docs/sdk-errors.md.");
  }
  console.error("Run `node sdk/scripts/check-contract-errors.mjs` to regenerate.");
  process.exitCode = 1;
} else {
  if (!tsUpToDate) {
    writeFileSync(tsOutput, generatedTs);
    console.log("Generated sdk/src/contract-errors.generated.ts from the contract error enum.");
  }
  if (!docUpToDate) {
    writeFileSync(docOutput, expectedDoc);
    console.log("Generated contract error table in docs/sdk-errors.md.");
  }
}
