import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  findMissing,
  findMissingCreationMatrix,
  message,
  findUnlistedDocs,
  unlistedMessage,
} from './check-surface-docs.mjs';

function repo({ block, fragments = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'surface-'));
  fs.mkdirSync(path.join(root, 'docs.d'));
  fs.writeFileSync(path.join(root, 'contract-spec.json'), JSON.stringify({
    functions: [{ name: '__constructor' }, { name: 'alpha' }, { name: 'beta' }],
  }));
  fs.writeFileSync(path.join(root, 'ARCHITECTURE_ESSENTIALS.md'),
    `# A\n\n## Contract surface\n\`\`\`\n${block}\n\`\`\`\n\n## Events\n\`\`\`\nbeta(x)\n\`\`\`\n`);
  for (const [name, text] of Object.entries(fragments)) fs.writeFileSync(path.join(root, 'docs.d', name), text);
  return root;
}
const frag = (line, section = 'Contract surface') =>
  `---\nfile: ARCHITECTURE_ESSENTIALS.md\nsection: ${section}\n---\n${line}\n`;

test('a function missing everywhere fails and the message names the fragment', () => {
  const root = repo({ block: 'alpha(a) -> ()' });
  const missing = findMissing(root);
  assert.deepEqual(missing, ['beta']);
  assert.match(message(missing), /section: Contract surface/);
  assert.match(message(missing), /beta\(<args>\)/);
});

test('a function covered by a pending fragment passes', () => {
  const root = repo({ block: 'alpha(a) -> ()', fragments: { '1-x.md': frag('beta(b) -> () // note') } });
  assert.deepEqual(findMissing(root), []);
});

test('a fragment anchored after a block line passes', () => {
  const fragment = '---\nfile: ARCHITECTURE_ESSENTIALS.md\nafter: "alpha(a) -> ()"\n---\nbeta(b) -> () // note\n';
  const root = repo({ block: 'alpha(a) -> ()', fragments: { '1-x.md': fragment } });
  assert.deepEqual(findMissing(root), []);
});

test('an after fragment anchored outside the block does not count', () => {
  const fragment = '---\nfile: ARCHITECTURE_ESSENTIALS.md\nafter: "beta(x)"\n---\nbeta(b) -> () // note\n';
  const root = repo({ block: 'alpha(a) -> ()', fragments: { '1-x.md': fragment } });
  assert.deepEqual(findMissing(root), ['beta']);
});

test('a function in the block passes, constructor is exempt', () => {
  const root = repo({ block: 'alpha(a) -> ()\nbeta(b) -> ()' });
  assert.deepEqual(findMissing(root), []);
});

test('a fragment for another section, or a name prefix, does not count', () => {
  const root = repo({
    block: 'alpha(a) -> ()\nbeta_two(b) -> ()',
    fragments: { '1-x.md': frag('beta(b) -> ()', 'Events') },
  });
  assert.deepEqual(findMissing(root), ['beta']);
});

test('a doc not linked from the README fails, adr and futurenet are exempt', () => {
  const root = repo({ block: 'alpha(a) -> ()\nbeta(b) -> ()' });
  fs.mkdirSync(path.join(root, 'docs', 'adr'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs', 'futurenet-compatibility-reports'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs', 'runbooks'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'listed.md'), '# Listed\n');
  fs.writeFileSync(path.join(root, 'docs', 'runbooks', 'hidden.md'), '# Hidden\n');
  fs.writeFileSync(path.join(root, 'docs', 'adr', '0001-x.md'), '# ADR\n');
  fs.writeFileSync(path.join(root, 'docs', 'futurenet-compatibility-reports', 'p23.md'), '# P\n');
  fs.writeFileSync(path.join(root, 'README.md'), '| [`docs/listed.md`](docs/listed.md) | Listed. |\n');
  assert.deepEqual(findUnlistedDocs(root), ['docs/runbooks/hidden.md']);
  assert.match(unlistedMessage(['docs/runbooks/hidden.md']), /section: Documentation/);
});

test('a doc covered by a pending README fragment passes', () => {
  const root = repo({ block: 'alpha(a) -> ()\nbeta(b) -> ()' });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'new.md'), '# New\n');
  fs.writeFileSync(path.join(root, 'README.md'), '# R\n');
  fs.writeFileSync(path.join(root, 'docs.d', '587-x.md'),
    '---\nfile: README.md\nsection: Documentation\n---\n| [`docs/new.md`](docs/new.md) | New. |\n');
  assert.deepEqual(findUnlistedDocs(root), []);
});

test('every create_* function in contract-spec.json has a row in docs/guides/creation-matrix.md', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  assert.deepEqual(findMissingCreationMatrix(repoRoot), []);
});

test('findMissingCreationMatrix flags any create_* function missing a matrix row', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'matrix-'));
  fs.mkdirSync(path.join(root, 'docs', 'guides'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'contract-spec.json'),
    JSON.stringify({
      functions: [
        { name: 'create_escrow' },
        { name: 'create_schedule' },
        { name: 'release' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(root, 'docs', 'guides', 'creation-matrix.md'),
    '| Entry Point | SDK |\n| :--- | :--- |\n| `create_escrow` | `client.createEscrow(...)` |\n',
  );
  assert.deepEqual(findMissingCreationMatrix(root), ['create_schedule']);
});
