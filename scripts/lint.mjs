#!/usr/bin/env node
/**
 * UNDRAWN project lint. Zero dependencies: the sandbox cannot reliably install
 * a registry tool, and these rules encode THIS project's invariants rather
 * than generic style. Run with `pnpm lint` (CI-safe: exit 1 on any finding).
 *
 * Rules were chosen from real regressions found during the B0-B3 review:
 *  - interpolated innerHTML (level-derived text must never become markup)
 *  - a backtick inside the inline CSS template (caused TS1005 once)
 *  - hard-coded protocol versions in a realm
 *  - level ids leaking into the engine-independent core algorithms
 *  - `as unknown as` faking a WorldState, and leftover console.log / TODO
 *  - an undefined --u-* palette variable
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', 'vendor', '.git', 'artifacts', '.workbuddy']);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(path, out);
    } else if (/\.(ts|mjs|js|json|css)$/.test(name)) {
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

const problems = [];
const add = (file, line, rule, detail) =>
  problems.push({ file: relative(ROOT, file), line, rule, detail });

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  const ownTool = rel === 'scripts/lint.mjs' || rel === 'scripts/format.mjs';
  // Only the two realm packs speak the wire protocol; save.ts has its own
  // unrelated `version: 1` schema tag.
  const realmFile = rel.endsWith('engine.pack.ts') || rel.endsWith('ui-controller.ts');
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    const n = i + 1;
    if (/\.innerHTML\s*=/.test(line) && !/innerHTML\s*=\s*TEMPLATE\s*;/.test(line)) {
      add(file, n, 'no-dynamic-innerHTML', 'build nodes with replaceChildren + textContent');
    }
    if (/console\.log\(/.test(line) && rel.startsWith('assets/')) {
      add(file, n, 'no-console-log', 'runtime code must not ship debug logging');
    }
    if (/\b(TODO|FIXME|XXX)\b/.test(line) && !ownTool) {
      add(file, n, 'no-unresolved-marker', 'resolve or record the item instead of leaving it in code');
    }
    if (/as unknown as/.test(line) && !ownTool) {
      add(file, n, 'no-faked-world', 'do not cast a fake object into a core type');
    }
    if (/version:\s*\d/.test(line) && realmFile) {
      add(file, n, 'no-hardcoded-protocol-version', 'import UNDRAWN_PROTOCOL_VERSION');
    }
  });

  // The inline stylesheet is a JS template literal: one stray backtick ends it
  // early and produces an opaque TS1005. Check the literal body explicitly.
  const marker = 'const CSS = `';
  const start = src.indexOf(marker);
  if (start >= 0) {
    const body = src.slice(start + marker.length);
    const end = body.indexOf('`;');
    if (end >= 0 && body.slice(0, end).includes('`')) {
      add(file, src.slice(0, start).split('\n').length, 'css-template-backtick',
        'a backtick inside the CSS template closes the string early');
    }
  }
}

// Core logic must stay level-agnostic: the six authored ids belong in
// levels.ts and its tests, never inside an algorithm.
for (const file of files.filter((f) =>
  f.includes('/core/') && !f.endsWith('levels.ts') && !f.includes('__tests__'))) {
  const src = readFileSync(file, 'utf8');
  if (/['"`]0[1-6]['"`]/.test(src)) {
    add(file, 1, 'core-is-level-agnostic', 'core algorithms must not name a specific level');
  }
}

// Every palette variable referenced by CSS must have a definition.
const uiPath = join(ROOT, 'assets/undrawn/ui-styles.ts');
if (existsSync(uiPath)) {
  const css = readFileSync(uiPath, 'utf8') + readFileSync(join(ROOT, 'assets/undrawn/controls.ts'), 'utf8');
  const defined = new Set([...css.matchAll(/(--u-[a-z]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--u-[a-z]+)\)/g)].map((m) => m[1]));
  for (const name of used) {
    if (!defined.has(name)) add(uiPath, 1, 'palette-variable-defined', `${name} is used but never defined`);
  }
}

if (problems.length) {
  console.error(`lint: ${problems.length} problem(s) in ${files.length} files`);
  for (const p of problems) {
    console.error(`  ${p.file}:${p.line} [${p.rule}] ${p.detail}`);
  }
  process.exit(1);
}
const version = readFileSync(join(ROOT, 'assets/undrawn/protocol.ts'), 'utf8')
  .match(/UNDRAWN_PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1] ?? '?';
console.error(`lint: ok (${files.length} files, protocol v${version})`);
