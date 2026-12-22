// Verifies the published layout: pack the SDK, unpack the tarball into a
// scratch project, and import every public entrypoint through the package
// name. The in-repo smoke checks resolve through this package's own
// exports map, so they cannot catch a subpath that points at a file the
// tarball does not contain.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sdkRoot = fileURLToPath(new URL("..", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "escrow-sdk-pack-smoke-"));

try {
  const packOutput = execFileSync(
    "npm",
    ["pack", "--json", "--pack-destination", scratch],
    { cwd: sdkRoot, encoding: "utf8" },
  );
  const [{ filename }] = JSON.parse(packOutput.slice(packOutput.indexOf("[")));

  const packageDir = join(scratch, "node_modules", "@docforum", "escrow-sdk");
  mkdirSync(packageDir, { recursive: true });
  execFileSync("tar", [
    "-xzf",
    join(scratch, filename),
    "-C",
    packageDir,
    "--strip-components=1",
  ]);

  // The tarball's only runtime dependency. Link the installed copy instead
  // of fetching it, so this check needs no network; Node resolves its own
  // dependencies from the real path.
  const stellarDir = join(scratch, "node_modules", "@stellar");
  mkdirSync(stellarDir, { recursive: true });
  symlinkSync(
    join(sdkRoot, "node_modules", "@stellar", "stellar-sdk"),
    join(stellarDir, "stellar-sdk"),
    "dir",
  );

  for (const types of [
    "dist/esm/index.d.ts",
    "dist/esm/testing.d.ts",
    "dist/esm/signers/wallets-kit.d.ts",
    "dist/esm/signers/ledger.d.ts",
  ]) {
    assert.ok(existsSync(join(packageDir, types)), `tarball is missing ${types}`);
  }

  writeFileSync(
    join(scratch, "check.mjs"),
    [
      'import assert from "node:assert/strict";',
      'import { EscrowClient } from "@docforum/escrow-sdk";',
      'import { WalletsKitSigner } from "@docforum/escrow-sdk/signers/wallets-kit";',
      'import { LedgerSigner } from "@docforum/escrow-sdk/signers/ledger";',
      'import { FakeEscrowClient } from "@docforum/escrow-sdk/testing";',
      'assert.equal(typeof EscrowClient, "function");',
      'assert.equal(typeof WalletsKitSigner, "function");',
      'assert.equal(typeof LedgerSigner, "function");',
      'assert.equal(typeof FakeEscrowClient, "function");',
      'console.log("packed entrypoints loaded");',
      "",
    ].join("\n"),
  );
  execFileSync(process.execPath, ["check.mjs"], { cwd: scratch, stdio: "inherit" });
  console.log("npm pack tarball entrypoints loaded (root, signers/wallets-kit, signers/ledger, testing)");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
