#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXCLUDED = new Set(['changelog.d', 'docs.d', 'contract-changes.d', '.changeset']);
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

function stripCode(markdown) {
  return markdown
    .replace(/(^|\n)[ \t]*(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*(?:\x60{3,}|~{3,})[ \t]*(?=\n|$)/g, '$1')
    .replace(/\x60[^\x60\n]*\x60/g, '');
}

function slugHeading(heading) {
  const text = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/[*_~]/g, '')
    .trim()
    .toLocaleLowerCase();
  return text.replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-');
}

function headingAnchors(markdown) {
  const anchors = new Set();
  const counts = new Map();
  for (const line of stripCode(markdown).split(/\r?\n/)) {
    const match = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const base = slugHeading(match[2]);
    if (!base) continue;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    anchors.add(count === 0 ? base : base + '-' + count);
  }
  return anchors;
}

function extractLinks(markdown) {
  const source = stripCode(markdown);
  const links = [];
  const pattern = /!?\[[^\]]*\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+[^)]*)?\)/g;
  for (const match of source.matchAll(pattern)) {
    const raw = match[1].startsWith('<') ? match[1].slice(1, -1) : match[1];
    links.push(raw.replace(/&amp;/g, '&'));
  }
  return links;
}

function resolveTarget(root, sourceFile, href) {
  let decoded;
  try { decoded = decodeURIComponent(href); }
  catch { return { error: 'invalid percent-encoding in ' + href }; }
  const hashIndex = decoded.indexOf('#');
  const pathname = (hashIndex === -1 ? decoded : decoded.slice(0, hashIndex)).split('?')[0];
  const fragment = hashIndex === -1 ? '' : decoded.slice(hashIndex + 1);
  const target = path.resolve(root, path.dirname(sourceFile), pathname || path.basename(sourceFile));
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { error: 'target escapes repository: ' + href };
  }
  let actual = target;
  if (existsSync(actual) && statSync(actual).isDirectory()) {
    // A directory link is valid on GitHub: it renders the directory listing.
    const index = ['README.md', 'index.md']
      .map((name) => path.join(target, name))
      .find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
    if (!index) return null;
    actual = index;
  }
  if (!existsSync(actual) || !statSync(actual).isFile()) return { error: 'missing file: ' + href };
  if (fragment && path.extname(actual).toLowerCase() === '.md') {
    const anchors = headingAnchors(readFileSync(actual, 'utf8'));
    if (!anchors.has(fragment.toLocaleLowerCase())) {
      return { error: 'missing anchor #' + fragment + ' in ' + path.relative(root, actual) };
    }
  }
  return null;
}

export function checkMarkdownLinks({ root = ROOT, files } = {}) {
  const tracked = files ?? execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  const errors = [];
  for (const file of tracked) {
    if (file.split('/').some((part) => EXCLUDED.has(part))) continue;
    const absolute = path.resolve(root, file);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) continue;
    for (const href of extractLinks(readFileSync(absolute, 'utf8'))) {
      if (!href || EXTERNAL.test(href)) continue;
      const problem = resolveTarget(root, file, href);
      if (problem) errors.push(file + ': ' + problem.error);
    }
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkMarkdownLinks();
  if (errors.length) {
    for (const error of errors) console.error('::error::' + error);
    process.exitCode = 1;
  } else {
    console.log('All tracked Markdown relative links and heading anchors are valid.');
  }
}
