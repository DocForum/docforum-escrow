import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sdkDir = fileURLToPath(new URL("..", import.meta.url));
const budgetPath = path.join(sdkDir, "bundle-budget.json");
const budget = JSON.parse(readFileSync(budgetPath, "utf8"));

const totalReportPath = "/tmp/docforum-escrow-sdk-browser-smoke/bundle-size.json";
const sdkOnlyReportPath = "/tmp/docforum-escrow-sdk-browser-smoke-sdk-only/bundle-size.json";

function runSmokeBrowser(extraEnv = {}) {
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npmCmd, ["run", "smoke:browser"], {
    cwd: sdkDir,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, ...extraEnv },
  });
}

runSmokeBrowser();
runSmokeBrowser({ SDK_BUNDLE_EXTERNAL: "1" });

const total = JSON.parse(readFileSync(totalReportPath, "utf8"));
const sdkOnly = JSON.parse(readFileSync(sdkOnlyReportPath, "utf8"));

const checks = [
  { name: "total.gzipBytes", actual: total.gzipBytes, limit: budget.total.gzipBytes },
  { name: "total.rawBytes", actual: total.rawBytes, limit: budget.total.rawBytes },
  { name: "sdkOnly.gzipBytes", actual: sdkOnly.gzipBytes, limit: budget.sdkOnly.gzipBytes },
  { name: "sdkOnly.rawBytes", actual: sdkOnly.rawBytes, limit: budget.sdkOnly.rawBytes },
];

let failed = false;
for (const { name, actual, limit } of checks) {
  const delta = actual - limit;
  const sign = delta > 0 ? "+" : "";
  const status = delta > 0 ? "FAIL" : "OK";
  console.log(`[bundle-budget] ${status} ${name}: ${actual} B (budget ${limit} B, delta ${sign}${delta} B)`);
  if (delta > 0) {
    failed = true;
  }
}

if (failed) {
  console.error(
    "\nBrowser bundle size exceeded sdk/bundle-budget.json. " +
      "Trim the bundle or, if the growth is intentional, update sdk/bundle-budget.json (see CONTRIBUTING.md).",
  );
  process.exit(1);
}
