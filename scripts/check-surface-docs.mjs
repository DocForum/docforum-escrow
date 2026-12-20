#!/usr/bin/env node
// Surface docs coverage: every public function in contract-spec.json must be
// listed in the "Contract surface" code block of ARCHITECTURE_ESSENTIALS.md,
// or in a pending docs.d/*.md fragment that targets that section (issue #475).
//
//   node scripts/check-surface-docs.mjs [repo-root]
//
// `__constructor` is exempt: it runs once at deployment and is not a callable
// entry point. No dependencies.
//
// It also checks the README Documentation index (issue #587): every .md file
// under docs/, except docs/adr/ and docs/futurenet-compatibility-reports/,
// must be linked from README.md or a pending docs.d fragment targeting it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXEMPT = new Set(['__constructor']);
const DOC = 'ARCHITECTURE_ESSENTIALS.md';
const SECTION = 'contract surface';

const norm = (s) => s.replace(/`/g, '').trim().toLowerCase();

// Text of the first fenced code block under the "Contract surface" heading.
export function surfaceBlock(doc) {
  const lines = doc.split(/\r?\n/);
  let start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && norm(l.replace(/^#+\s*/, '')) === SECTION);
  if (start < 0) throw new Error(`${DOC}: no "Contract surface" heading`);
  const out = [];
  let inside = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) {
      if (inside) return out.join('\n');
      inside = true;
      continue;
    }
    if (!inside && /^#{1,6}\s/.test(lines[i])) break;
    if (inside) out.push(lines[i]);
  }
  throw new Error(`${DOC}: no code block under "Contract surface"`);
}

// Bodies of pending fragments aimed at the Contract surface section: either a
// `section:` fragment, or an `after:` fragment anchored on one of the block's
// own lines, which is how docs.d/README.md says to add a listing line.
export function fragmentBodies(dir, block = '') {
  if (!fs.existsSync(dir)) return [];
  const blockLines = block.split(/\r?\n/);
  const bodies = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md').sort()) {
    const m = fs.readFileSync(path.join(dir, f), 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!m) continue;
    const meta = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([a-z]+):\s*(.*)$/);
      if (kv) meta[kv[1]] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    if (meta.file !== DOC) continue;
    const inSection = meta.section && norm(meta.section) === SECTION;
    const afterBlockLine = meta.after && blockLines.some((l) => l.includes(meta.after));
    if (inSection || afterBlockLine) bodies.push({ file: f, body: m[2] });
  }
  return bodies;
}

const mentions = (text, name) => new RegExp(`(^|[^A-Za-z0-9_])${name}\\(`, 'm').test(text);

const CREATION_MATRIX = path.join('docs', 'guides', 'creation-matrix.md');

export function findMissingCreationMatrix(root) {
  const spec = JSON.parse(fs.readFileSync(path.join(root, 'contract-spec.json'), 'utf8'));
  const matrixPath = path.join(root, CREATION_MATRIX);
  const matrix = fs.existsSync(matrixPath) ? fs.readFileSync(matrixPath, 'utf8') : '';
  return spec.functions
    .map((f) => f.name)
    .filter((n) => n.startsWith('create_'))
    .filter((n) => !new RegExp(`^\\|\\s*\`${n}\`\\s*\\|`, 'm').test(matrix));
}

export function findMissing(root) {
  const spec = JSON.parse(fs.readFileSync(path.join(root, 'contract-spec.json'), 'utf8'));
  const block = surfaceBlock(fs.readFileSync(path.join(root, DOC), 'utf8'));
  const frags = fragmentBodies(path.join(root, 'docs.d'), block);
  return spec.functions
    .map((f) => f.name)
    .filter((n) => !EXEMPT.has(n))
    .filter((n) => !mentions(block, n) && !frags.some((fr) => mentions(fr.body, n)));
}

export function message(missing) {
  return [
    `${missing.length} public function(s) in contract-spec.json have no line in the "Contract surface" block of ${DOC}:`,
    ...missing.map((n) => `  - ${n}`),
    '',
    'Add a fragment, e.g. docs.d/<issue>-<slug>.md (do not edit ARCHITECTURE_ESSENTIALS.md directly):',
    '',
    '---',
    `file: ${DOC}`,
    'section: Contract surface',
    '---',
    ...missing.map((n) => `${n}(<args>) -> <return> // <issue/ADR, who authorizes, which states, testnet status>`),
  ].join('\n');
}

// Doc files that must appear in the README index, as repo-relative paths.
export function docFiles(root) {
  const docsDir = path.join(root, 'docs');
  if (!fs.existsSync(docsDir)) return [];
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (rel === 'docs/adr' || rel === 'docs/futurenet-compatibility-reports') continue;
        walk(full);
      } else if (e.name.endsWith('.md')) out.push(rel);
    }
  };
  walk(docsDir);
  return out;
}

export function findUnlistedDocs(root) {
  const readmePath = path.join(root, 'README.md');
  const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const fragDir = path.join(root, 'docs.d');
  let fragText = '';
  if (fs.existsSync(fragDir)) {
    for (const f of fs.readdirSync(fragDir).filter((n) => n.endsWith('.md') && n !== 'README.md').sort()) {
      const text = fs.readFileSync(path.join(fragDir, f), 'utf8');
      if (/^file:\s*README\.md\s*$/m.test(text)) fragText += text + '\n';
    }
  }
  const linked = readme + '\n' + fragText;
  return docFiles(root).filter((rel) => !linked.includes(`](${rel})`) && !linked.includes(`](./${rel})`));
}

export function unlistedMessage(missing) {
  return [
    `${missing.length} doc(s) under docs/ are not linked from the README Documentation table:`,
    ...missing.map((n) => `  - ${n}`),
    '',
    'Add a row through a docs.d fragment (do not edit README.md directly), e.g.:',
    '',
    '---',
    'file: README.md',
    'section: Documentation',
    '---',
    ...missing.map((n) => `| [\`${n}\`](${n}) | One-line purpose. |`),
  ].join('\n');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const missing = findMissing(root);
  const unlisted = findUnlistedDocs(root);
  const missingMatrix = fs.existsSync(path.join(root, CREATION_MATRIX))
    ? findMissingCreationMatrix(root)
    : [];
  if (missing.length) console.error(message(missing));
  if (unlisted.length) console.error(unlistedMessage(unlisted));
  if (missingMatrix.length) {
    console.error(
      `${missingMatrix.length} create_* function(s) in contract-spec.json have no row in ${CREATION_MATRIX}:\n` +
        missingMatrix.map((n) => `  - ${n}`).join('\n'),
    );
  }
  if (missing.length || unlisted.length || missingMatrix.length) process.exit(1);
  console.log('surface docs: every public function, creation matrix entry, and doc is covered');
}
