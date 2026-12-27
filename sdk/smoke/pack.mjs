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
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const sdkRoot = fileURLToPath(new URL("..", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "escrow-sdk-pack-smoke-"));

// Directory of an installed package, found by resolving its entry point so the
// check works whether npm installed into `sdk/node_modules` or hoisted it to the
// repository root.
function packageDirOf(specifier) {
  const fromSdk = createRequire(
    new URL("../package.json", import.meta.url),
  );
  let directory = dirname(fromSdk.resolve(specifier));
  for (;;) {
    // Packages such as @stellar/stellar-sdk ship nested package.json files
    // (for example lib/cjs/package.json), so match on the name, not on the
    // first package.json found.
    const manifest = join(directory, "package.json");
    if (existsSync(manifest)) {
      const { name } = JSON.parse(readFileSync(manifest, "utf8"));
      if (name === specifier) return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) {
      throw new Error(`Could not find the package directory for ${specifier}`);
    }
    directory = parent;
  }
}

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
  // dependencies from the real path. Resolve it by package name rather than
  // assuming `sdk/node_modules`: the repository root declares `sdk` as an npm
  // workspace, so an install can hoist the dependency to the root
  // `node_modules` (issue #549).
  const stellarPackageDir = packageDirOf("@stellar/stellar-sdk");
  const stellarDir = join(scratch, "node_modules", "@stellar");
  mkdirSync(stellarDir, { recursive: true });
  symlinkSync(stellarPackageDir, join(stellarDir, "stellar-sdk"), "dir");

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
