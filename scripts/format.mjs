#!/usr/bin/env node
/**
 * UNDRAWN source formatter. Zero dependencies and deliberately conservative:
 * it normalises line endings, leading tabs, trailing whitespace and the final
 * newline ONLY. It never re-wraps code or CSS, so `pnpm format` cannot churn
 * the carefully measured inline stylesheet or introduce a visual regression.
 *
 *   pnpm format          rewrite files in place
 *   pnpm format:check    report drift, exit 1 (for CI / acceptance)
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHECK = process.argv.includes('--check');
const SKIP_DIRS = new Set(['node_modules', 'dist', 'vendor', '.git', 'artifacts', '.workbuddy']);
const EXT = /\.(ts|mjs|js|json|css)$/;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(path, out);
    } else if (EXT.test(name)) {
      out.push(path);
    }
  }
  return out;
}

const files = [
  ...walk(join(ROOT, 'assets')),
  ...walk(join(ROOT, 'scripts')),
  ...['package.json', 'template.json', 'forge.json', 'vitest.config.ts', 'tsconfig.json']
    .map((f) => join(ROOT, f)).filter(existsSync),
];

function normalize(src) {
  const body = src.replace(/\r\n?/g, '\n').split('\n')
    .map((line) => line.replace(/^\t+/, (tabs) => '  '.repeat(tabs.length)).replace(/[ \t]+$/, ''))
    .join('\n');
  return body.endsWith('\n') ? body : `${body}\n`;
}

const drift = [];
for (const file of files) {
  const before = readFileSync(file, 'utf8');
  const after = normalize(before);
  if (after === before) continue;
  drift.push(relative(ROOT, file));
  if (!CHECK) writeFileSync(file, after, 'utf8');
}

if (drift.length) {
  const verb = CHECK ? 'need formatting' : 'formatted';
  console.error(`format: ${drift.length} file(s) ${verb}`);
  for (const f of drift) console.error(`  ${f}`);
  if (CHECK) process.exit(1);
} else {
  console.error(`format: ok (${files.length} files)`);
}
