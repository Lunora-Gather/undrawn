import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const root = 'artifacts/pages/';
const scope = 'https://example.org/undrawn/';
const code = readFileSync(root + 'quick-start.js', 'utf8');
const { artifacts, runtime } = JSON.parse(readFileSync(root + 'forgeax-dist.json'));
const shader = runtime.shaderManifestUrl;
const script = artifacts.find(a => a.path.startsWith('assets/main-')).path;

function driver() {
  const handlers = {}, requests = [], timers = [];
  const self = {
    registration: { scope }, clients: { claim() {} },
    addEventListener: (name, fn) => { handlers[name] = fn; },
  };
  let fail = false;
  const fetch = async url => {
    requests.push(url.url ?? String(url));
    if (fail) { fail = false; throw Error('network down'); }
    return new Response('body-' + requests.length);
  };
  runInNewContext(code, { self, fetch, Response, URL, setTimeout: f => timers.push(f) });
  function request(path, options = {}) {
    let result;
    const req = new Request(new URL(path, scope), options);
    handlers.fetch({ request: req, respondWith: value => { result = value; } });
    return result;
  }
  return { request, requests, handlers, timers, failOnce: () => { fail = true; } };
}

test('delivered modules are byte-identical to the engine output', async () => {
  const d = driver();
  let count = 0;
  for (const file of artifacts) {
    if (!file.path.endsWith('.js') || file.bytes > 256 * 1024) continue;
    const response = await d.request(file.path);
    if (!response) continue;
    assert.equal(response.headers.get('content-type'), 'text/javascript');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync('dist/' + file.path));
    count++;
  }
  assert(count > 20 && d.request(script));
  assert.equal(d.requests.length, 0);
});

test('leave other origins, pages, old scripts and bypass requests alone', () => {
  const d = driver();
  for (const url of ['/', 'index.html', 'other.js', script + '?v=2', '../' + script,
    'https://example.net/undrawn/' + script, 'assets/main-old.js']) {
    assert.equal(d.request(url), undefined);
  }
  for (const options of [{ method: 'POST' }, { cache: 'reload' }, { cache: 'no-store' },
    { headers: { Range: 'bytes=1-2' } }, { headers: { Authorization: 'test' } }]) {
    assert.equal(d.request(script, options), undefined);
  }
});

test('share a download across consumers, expire and reset on navigation', async () => {
  const d = driver();
  d.handlers.activate({ waitUntil() {} });
  const pair = await Promise.all([d.request(shader), d.request(shader)]);
  assert.equal(await pair[0].text(), await pair[1].text());
  assert.deepEqual(d.requests, [scope + shader, scope + runtime.packIndexUrl]);
  d.handlers.fetch({ request: { mode: 'navigate', method: 'GET', url: scope + '?challenge=d20261223' } });
  await d.request(shader);
  assert.equal(d.requests.length, 3);
  d.timers.forEach(fn => fn());
  await d.request(shader);
  assert.equal(d.requests.length, 4);
});

test('recover from a failed transfer and honor engine reset', async () => {
  const d = driver();
  d.failOnce();
  assert.equal(await (await d.request(shader)).text(), 'body-2');
  await d.request(shader);
  assert.equal(d.requests.length, 3);
  for (const action of ['prepare', 'reset']) {
    let ack;
    d.handlers.message({
      data: { project: 'undrawn', kind: 'forgeax-startup-cache', protocol: 'forgeax-startup-cache/1', action },
      ports: [{ postMessage: response => { ack = response.ok; } }],
    });
    assert.equal(ack, true);
    await d.request(shader);
    assert.equal(d.requests.length, action === 'reset' ? 4 : 3);
  }
});

test('forward home navigation and pack requests intact without retaining either', async () => {
  const d = driver();
  const descriptor = artifacts.find(item => item.path.endsWith('.pack.json')).path;
  for (let i = 0; i < 2; i++) {
    const request = { mode: 'navigate', method: 'GET', url: scope };
    let response;
    d.handlers.fetch({ request, respondWith: value => { response = value; } });
    assert.equal((await response).status, 200);
    assert.equal((await d.request(descriptor)).status, 200);
    assert.equal(d.request(descriptor + '?refresh=1'), undefined);
  }
  assert.deepEqual(d.requests, [scope, scope + descriptor, scope, scope + descriptor]);
});
