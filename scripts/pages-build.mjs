// Stage the verified ForgeAX output unchanged. One optional, same-scope
// response carries the small hashed modules needed across worker boundaries.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';

const root = 'dist';
const out = 'artifacts/pages';
const manifest = JSON.parse(readFileSync(join(root, 'forgeax-dist.json')));
assert.equal(manifest.base, '/undrawn/');
assert.equal(manifest.project.id, 'undrawn');
const { shaderManifestUrl: shader, packIndexUrl: index } = manifest.runtime;
const modules = {};
let engine;
const paths = new Set();
for (const { path, sha256, bytes } of manifest.artifacts) {
  assert(/^[\w./-]+$/.test(path) && !path.startsWith('/') && !path.includes('..') && !paths.has(path));
  paths.add(path);
  const data = readFileSync(join(root, path));
  assert.equal(data.length, bytes, path);
  assert.equal(createHash('sha256').update(data).digest('hex'), sha256, path);
  if (!/^assets\/[\w-]+-[\w-]{8}\.js$/.test(path)) continue;
  if (bytes > 1024 * 1024) {
    assert(!engine, 'Review new large modules before shipping');
    engine = path;
  }
  // Leave large resources like controller databases on demand.
  if (bytes <= 256 * 1024) {
    const source = data.toString('utf8');
    assert(Buffer.from(source).equals(data), path);
    modules[path] = source;
  }
}
const html = readFileSync(join(root, 'index.html'), 'utf8');
assert(engine && html.includes(manifest.base + engine));
assert(paths.has(shader) && paths.has(index));
assert(html.includes('./quick-start.js') && !paths.has('quick-start.js'));
const prefix = 'const { modules, shader, index, engine } = ' +
  JSON.stringify({ modules, shader, index, engine }) + ';\n';
const code = prefix + readFileSync(new URL('pages-worker.js', import.meta.url), 'utf8');
new Script(code);
const compressed = gzipSync(code).length;
assert(compressed < 450 * 1024, 'Startup worker exceeded 450 KiB compressed');
const temp = out + '.tmp';
assert(!existsSync(temp), 'A previous staging directory still exists');
cpSync(root, temp, { recursive: true });
writeFileSync(join(temp, 'quick-start.js'), code, { flag: 'wx' });
if (existsSync(out)) {
  assert(existsSync(join(out, 'quick-start.js')), 'Refusing to replace an unrelated output');
  rmSync(out, { recursive: true });
}
renameSync(temp, out);
process.stdout.write(JSON.stringify({ out, modules: Object.keys(modules).length, compressed }) + '\n');
