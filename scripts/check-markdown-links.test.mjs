import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkMarkdownLinks } from './check-markdown-links.mjs';

function fixture(t, files) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'markdown-links-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

test('accepts relative files, same-file anchors, and GitHub heading slugs', (t) => {
  const root = fixture(t, {
    'README.md': '# Getting Started\n\n[guide](docs/guide.md#quick-start) [self](#getting-started)\n',
    'docs/guide.md': '## Quick Start\n',
  });
  assert.deepEqual(checkMarkdownLinks({ root, files: ['README.md', 'docs/guide.md'] }), []);
});

test('accepts directory links, with or without a README', (t) => {
  const root = fixture(t, {
    'README.md': '[action](action) [sdk](sdk#usage)\n',
    'action/action.yml': 'name: escrow\n',
    'sdk/README.md': '## Usage\n',
  });
  assert.deepEqual(checkMarkdownLinks({ root, files: ['README.md', 'sdk/README.md'] }), []);
});

test('reports missing files and anchors', (t) => {
  const root = fixture(t, {
    'README.md': '[missing](nope.md) [anchor](docs/guide.md#not-here)\n',
    'docs/guide.md': '# Present\n',
  });
  const errors = checkMarkdownLinks({ root, files: ['README.md', 'docs/guide.md'] });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /missing file: nope\.md/);
  assert.match(errors[1], /missing anchor #not-here/);
});

test('uses duplicate heading suffixes and ignores code and external links', (t) => {
  const root = fixture(t, {
    'README.md': '# Repeat\n# Repeat\n[second](#repeat-1)\n\n~~~md\n[ignored](missing.md)\n~~~\n[external](https://example.com/x)\n',
  });
  assert.deepEqual(checkMarkdownLinks({ root, files: ['README.md'] }), []);
});

test('ignores generated changelog and changeset fragments', (t) => {
  const root = fixture(t, {
    'README.md': '# Home\n',
    'changelog.d/entry.md': '[generated](missing.md)\n',
    'docs.d/entry.md': '[generated](missing.md)\n',
    'contract-changes.d/entry.md': '[generated](missing.md)\n',
    '.changeset/entry.md': '[generated](missing.md)\n',
  });
  assert.deepEqual(checkMarkdownLinks({
    root,
    files: ['README.md', 'changelog.d/entry.md', 'docs.d/entry.md', 'contract-changes.d/entry.md', '.changeset/entry.md'],
  }), []);
});
