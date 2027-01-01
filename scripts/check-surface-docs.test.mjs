import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractEvents, eventsMessage, findMissing, findMissingEvents, findUnlistedDocs, message, snakeCase, unlistedMessage } from './check-surface-docs.mjs';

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

// --- Event coverage (issue #605) ---

// A repo with contract sources under contracts/escrow/src/ and an Events
// section; `after` is text that the docs place outside the Events section.
function eventRepo({ src, events, fragments = {}, after = '' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'));
  fs.mkdirSync(path.join(root, 'docs.d'));
  fs.mkdirSync(path.join(root, 'contracts', 'escrow', 'src'), { recursive: true });
  for (const [name, text] of Object.entries(src)) {
    fs.mkdirSync(path.dirname(path.join(root, 'contracts', 'escrow', 'src', name)), { recursive: true });
    fs.writeFileSync(path.join(root, 'contracts', 'escrow', 'src', name), text);
  }
  fs.writeFileSync(path.join(root, 'ARCHITECTURE_ESSENTIALS.md'),
    `# A\n\n## Contract surface\n\`\`\`\nalpha(a)\n\`\`\`\n\n## Events\n\n${events}\n\n## Later\n\n${after}\n`);
  for (const [name, text] of Object.entries(fragments)) fs.writeFileSync(path.join(root, 'docs.d', name), text);
  return root;
}
const publish = (topics, data = '()') =>
  `fn f(env: Env, id: u64) {\n    env.events().publish(\n        (${topics}),\n        ${data},\n    );\n}\n`;
const topicsOf = (root) => findMissingEvents(root).map((e) => e.topics);

test('snake_case matches soroban-sdk event names', () => {
  assert.equal(snakeCase('RefundDeadlineExtended'), 'refund_deadline_extended');
  assert.equal(snakeCase('PayeeRefunded'), 'payee_refunded');
  assert.equal(snakeCase('Paused'), 'paused');
  assert.equal(snakeCase('HTTPError'), 'http_error');
  assert.equal(snakeCase('Version2Bump'), 'version2_bump');
});

test('a published event missing from the Events section fails, with its source line', () => {
  const root = eventRepo({
    src: { 'a.rs': publish('symbol_short!("top_up"), id'), 'b.rs': publish('symbol_short!("dummy"), id') },
    events: '- `top_up` — topic `("top_up", escrow_id)`',
  });
  const missing = findMissingEvents(root);
  assert.deepEqual(missing.map((e) => e.topics), [['dummy']]);
  assert.equal(missing[0].file, 'contracts/escrow/src/b.rs');
  assert.equal(missing[0].line, 2);
  assert.match(eventsMessage(missing), /\("dummy", …\)  contracts\/escrow\/src\/b\.rs:2/);
  assert.match(eventsMessage(missing), /after: "<an existing line of the Events section>"/);
});

test('every leading literal topic must match, in order', () => {
  const src = {
    'recurring.rs': publish('symbol_short!("schedule"), symbol_short!("created"), id')
      + publish('symbol_short!("schedule"), symbol_short!("funded"), id'),
  };
  const root = eventRepo({ src, events: '- topic `("schedule", "created", schedule_id)`\n- topic `("funded", "schedule")`' });
  assert.deepEqual(topicsOf(root), [['schedule', 'funded']]);
});

test('Symbol::new topics and one-element tuples are read', () => {
  const root = eventRepo({
    src: { 'a.rs': publish('Symbol::new(&env, "long_event_name"),') + publish('soroban_sdk::Symbol::new(&env, "other"), id') },
    events: '`("long_event_name")` and `("other", id)`',
  });
  assert.deepEqual(topicsOf(root), []);
  assert.deepEqual(contractEvents(root).map((e) => e.topics), [['long_event_name'], ['other']]);
});

test('a #[contractevent] struct maps to its snake_case topic', () => {
  const src = {
    'events.rs': '#[contractevent]\n#[derive(Clone, Debug)]\npub struct RefundDeadlineExtended {\n    #[topic]\n    pub escrow_id: u64,\n}\n',
  };
  // The struct name itself is not the topic.
  assert.deepEqual(topicsOf(eventRepo({ src, events: '`("RefundDeadlineExtended", escrow_id)`' })), [['refund_deadline_extended']]);
  assert.deepEqual(topicsOf(eventRepo({ src, events: '`("refund_deadline_extended", escrow_id)`' })), []);
});

test('a #[contractevent] topics list overrides the struct name', () => {
  const src = { 'events.rs': '#[contractevent(topics = ["custom", "name"], data_format = "vec")]\npub(crate) struct Ignored {\n    pub x: u32,\n}\n' };
  const root = eventRepo({ src, events: '`("custom", "name", x)`' });
  assert.deepEqual(contractEvents(root).map((e) => e.topics), [['custom', 'name']]);
  assert.deepEqual(topicsOf(root), []);
});

test('a pending fragment aimed at the Events section covers an event', () => {
  const src = { 'a.rs': publish('symbol_short!("top_up"), id') + publish('symbol_short!("settled"), id') };
  const events = '- `top_up` — topic `("top_up", escrow_id)`';
  const anchored = {
    '1-x.md': "---\nfile: ARCHITECTURE_ESSENTIALS.md\nafter: 'topic `(\"top_up\"'\n---\n- `settled` — topic `(\"settled\", escrow_id)`\n",
  };
  assert.deepEqual(topicsOf(eventRepo({ src, events, fragments: anchored })), []);
  const section = { '1-x.md': '---\nfile: ARCHITECTURE_ESSENTIALS.md\nsection: Events\n---\n`("settled", escrow_id)`\n' };
  assert.deepEqual(topicsOf(eventRepo({ src, events, fragments: section })), []);
});

test('mentions outside the Events section, or in other fragments, do not count', () => {
  const src = { 'a.rs': publish('symbol_short!("settled"), id') };
  const other = { '1-x.md': '---\nfile: ARCHITECTURE_ESSENTIALS.md\nsection: Contract surface\n---\n`("settled", escrow_id)`\n' };
  const root = eventRepo({ src, events: 'Nothing here mentions it but `settled` in prose.', fragments: other, after: '`("settled", escrow_id)`' });
  assert.deepEqual(topicsOf(root), [['settled']]);
});

test('commented-out publishes are ignored and duplicate topics are reported once', () => {
  const src = {
    'a.rs': '/// env.events().publish((symbol_short!("in_doc"), id), ());\n' + publish('symbol_short!("rotate"), id'),
    'b.rs': publish('symbol_short!("rotate"), id'),
  };
  const root = eventRepo({ src, events: 'none yet' });
  assert.deepEqual(topicsOf(root), [['rotate']]);
});

test('a publish whose first topic is not a literal is reported as unreadable', () => {
  const src = { 'a.rs': publish('action, id') + 'fn g(env: Env, t: (Symbol, u64)) { env.events().publish(t, ()); }\n' };
  const missing = findMissingEvents(eventRepo({ src, events: '`("action", id)`' }));
  assert.deepEqual(missing.map((e) => [e.topics, e.line]), [[[], 2], [[], 7]]);
  assert.match(eventsMessage(missing), /2 events\(\)\.publish call\(s\) have a first topic that is not a symbol_short!\/Symbol::new literal/);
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
  const spec = JSON.parse(fs.readFileSync(path.join(repoRoot, 'contract-spec.json'), 'utf8'));
  const matrix = fs.readFileSync(path.join(repoRoot, 'docs', 'guides', 'creation-matrix.md'), 'utf8');
  const createFns = spec.functions
    .map((f) => f.name)
    .filter((name) => name.startsWith('create_'));
  const matrixRows = matrix.split('\n').map((line) => line.trim());
  const missing = createFns.filter(
    (name) => !matrixRows.some((row) => row.startsWith(`| \`${name}\` |`)),
  );
  assert.deepEqual(missing, []);
});
