import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSize, MAX_WASM_BYTES, WARN_SPARE_BYTES } from './check-wasm-size.mjs';

const script = fileURLToPath(new URL('./check-wasm-size.mjs', import.meta.url));

test('accepts a WASM exactly at the limit and rejects one byte more', () => {
  assert.equal(checkSize(MAX_WASM_BYTES).level, 'warning');
  assert.equal(checkSize(MAX_WASM_BYTES + 1).level, 'error');
  assert.match(checkSize(MAX_WASM_BYTES + 696).message, /696 over/);
});

test('warns only when little room is left', () => {
  assert.equal(checkSize(MAX_WASM_BYTES - WARN_SPARE_BYTES).level, 'notice');
  assert.equal(checkSize(MAX_WASM_BYTES - WARN_SPARE_BYTES + 1).level, 'warning');
});

test('exit codes: 0 when it fits, 1 when too big, non-zero without a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wasm-size-'));
  const env = { ...process.env, GITHUB_STEP_SUMMARY: '' };
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env });
  try {
    const file = join(dir, 'contract.wasm');
    writeFileSync(file, Buffer.alloc(1_000));
    assert.equal(run(file).status, 0);
    writeFileSync(file, Buffer.alloc(MAX_WASM_BYTES + 1));
    assert.equal(run(file).status, 1);
    assert.equal(run().status, 2);
    assert.notEqual(run(join(dir, 'missing.wasm')).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
