#!/usr/bin/env node
// Surface docs coverage: every public function in contract-spec.json must be
// listed in the "Contract surface" code block of ARCHITECTURE_ESSENTIALS.md,
// or in a pending docs.d/*.md fragment that targets that section (issue #475).
// Every event the contract publishes must likewise have its topic in the
// "Events" section, or in a pending fragment aimed at it (issue #605).
//
//   node scripts/check-surface-docs.mjs [repo-root]
//
// `__constructor` is exempt: it runs once at deployment and is not a callable
// entry point.
//
// Events are read from the contract source under contracts/escrow/src/:
//   - `env.events().publish((symbol_short!("a"), symbol_short!("b"), id), ..)`
//     has the topic ("a", "b"): its leading literal topics (`symbol_short!` or
//     `Symbol::new(env, "..")`), up to the first topic that is not a literal.
//   - `#[contractevent] pub struct FooBar { .. }` has the topic ("foo_bar"):
//     the struct name in snake_case, which is how soroban-sdk names it (heck's
//     `to_snake_case`), or the attribute's `topics = [..]` list when it gives
//     one. Its `#[topic]` fields follow and are not matched.
// An event counts as documented when the section contains its topic tuple as
// the docs write it, e.g. `("schedule", "created", schedule_id)` covers
// ("schedule", "created"); the bare name in prose does not. A `publish` whose
// first topic is not a literal cannot be checked, so it is reported as well.
// No dependencies.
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
const EVENTS_SECTION = 'events';
const CONTRACT_SRC = path.join('contracts', 'escrow', 'src');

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

// Text of the "Events" section: from its heading to the next heading of the
// same or a higher level. Headings inside fenced code blocks are ignored.
export function eventsSection(doc) {
  const lines = doc.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && norm(l.replace(/^#+\s*/, '')) === EVENTS_SECTION);
  if (start < 0) throw new Error(`${DOC}: no "Events" heading`);
  const level = lines[start].match(/^#+/)[0].length;
  const out = [];
  let fenced = false;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fenced = !fenced;
    const heading = !fenced && lines[i].match(/^(#{1,6})\s/);
    if (heading && heading[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

// Bodies of pending fragments aimed at a section (Contract surface unless
// given): either a `section:` fragment, or an `after:` fragment anchored on one
// of the section's own lines, which is how docs.d/README.md says to add a
// listing line.
export function fragmentBodies(dir, block = '', section = SECTION) {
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
    const inSection = meta.section && norm(meta.section) === section;
    const afterBlockLine = meta.after && blockLines.some((l) => l.includes(meta.after));
    if (inSection || afterBlockLine) bodies.push({ file: f, body: m[2] });
  }
  return bodies;
}

const mentions = (text, name) => new RegExp(`(^|[^A-Za-z0-9_])${name}\\(`, 'm').test(text);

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

// soroban-sdk names a `#[contractevent]` struct with heck's to_snake_case:
// RefundDeadlineExtended -> refund_deadline_extended, HTTPError -> http_error.
export function snakeCase(name) {
  return name
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const LITERAL_TOPIC = /^(?:symbol_short!\(\s*"([^"]*)"\s*\)|(?:[A-Za-z_][A-Za-z0-9_]*::)*Symbol::new\(\s*[^,()]+,\s*"([^"]*)"\s*\))/;

// Leading literal topics of the tuple that starts at text[i] (just after `(`).
function literalTopics(text, i) {
  const topics = [];
  for (;;) {
    while (/\s/.test(text[i])) i++;
    const m = text.slice(i).match(LITERAL_TOPIC);
    if (!m) return topics;
    topics.push(m[1] ?? m[2]);
    i += m[0].length;
    while (/\s/.test(text[i])) i++;
    if (text[i] !== ',') return topics;
    i++;
  }
}

function rustFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return rustFiles(p);
      return e.name.endsWith('.rs') ? [p] : [];
    });
}

// Every event published under contracts/escrow/src/: { topics, file, line, source }.
// `topics` is empty for a publish whose first topic is not a literal.
export function contractEvents(root) {
  const dir = path.join(root, CONTRACT_SRC);
  if (!fs.existsSync(dir)) throw new Error(`${CONTRACT_SRC}: not found`);
  const events = [];
  for (const file of rustFiles(dir)) {
    // Drop whole-line comments (doc comments included) so an example in a
    // comment is not read as code; line numbers are kept.
    const text = fs.readFileSync(file, 'utf8').replace(/^[ \t]*\/\/.*$/gm, '');
    const rel = path.relative(root, file).split(path.sep).join('/');
    for (const m of text.matchAll(/events\(\)\s*\.publish\(\s*/g)) {
      const at = m.index + m[0].length;
      const topics = text[at] === '(' ? literalTopics(text, at + 1) : [];
      events.push({ topics, file: rel, line: lineAt(text, m.index), source: 'events().publish' });
    }
    const struct = /#\[contractevent(?:\(([^)]*)\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/g;
    for (const m of text.matchAll(struct)) {
      const listed = (m[1] || '').match(/topics\s*=\s*\[([^\]]*)\]/);
      const topics = listed ? [...listed[1].matchAll(/"([^"]*)"/g)].map((t) => t[1]) : [snakeCase(m[2])];
      events.push({ topics, file: rel, line: lineAt(text, m.index), source: `#[contractevent] ${m[2]}` });
    }
  }
  return events;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const documentsTopic = (text, topics) =>
  new RegExp(`\\(\\s*${topics.map((t) => `"${escapeRe(t)}"`).join('\\s*,\\s*')}\\s*[,)]`).test(text);

// Published events with no topic in the Events section or a pending fragment
// aimed at it, plus every publish whose topic could not be read.
export function findMissingEvents(root) {
  const section = eventsSection(fs.readFileSync(path.join(root, DOC), 'utf8'));
  const frags = fragmentBodies(path.join(root, 'docs.d'), section, EVENTS_SECTION);
  const seen = new Set();
  return contractEvents(root).filter((e) => {
    if (!e.topics.length) return true;
    const key = JSON.stringify(e.topics);
    if (seen.has(key)) return false;
    seen.add(key);
    return !documentsTopic(section, e.topics) && !frags.some((fr) => documentsTopic(fr.body, e.topics));
  });
}

const tuple = (topics) => `(${topics.map((t) => `"${t}"`).join(', ')}, …)`;

export function eventsMessage(missing) {
  const unreadable = missing.filter((e) => !e.topics.length);
  const undocumented = missing.filter((e) => e.topics.length);
  const out = [];
  if (undocumented.length) {
    out.push(
      `${undocumented.length} event(s) the contract publishes have no topic in the "Events" section of ${DOC}:`,
      ...undocumented.map((e) => `  - ${tuple(e.topics)}  ${e.file}:${e.line} (${e.source})`),
      '',
      'Add each topic as the contract publishes it in a fragment, e.g. docs.d/<issue>-<slug>.md (do not edit ARCHITECTURE_ESSENTIALS.md directly):',
      '',
      '---',
      `file: ${DOC}`,
      'after: "<an existing line of the Events section>"',
      '---',
      ...undocumented.map((e) => `- \`${e.topics.join(' ')}\` — topic \`${tuple(e.topics)}\`, payload \`(<fields>)\``),
    );
  }
  if (unreadable.length) {
    if (out.length) out.push('');
    out.push(
      `${unreadable.length} events().publish call(s) have a first topic that is not a symbol_short!/Symbol::new literal, so their topic cannot be checked:`,
      ...unreadable.map((e) => `  - ${e.file}:${e.line}`),
      'Start the topic tuple with a literal symbol.',
    );
  }
  return out.join('\n');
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
  const missingEvents = findMissingEvents(root);
  const unlisted = findUnlistedDocs(root);
  if (missing.length) console.error(message(missing));
  if (missing.length && missingEvents.length) console.error('');
  if (missingEvents.length) console.error(eventsMessage(missingEvents));
  if (unlisted.length) console.error(unlistedMessage(unlisted));
  if (missing.length || missingEvents.length || unlisted.length) process.exit(1);
  console.log('surface docs: every public function and published event is covered, every doc is listed in the README');
}
