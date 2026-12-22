// HTTP delivery only. pages-build.mjs supplies immutable, build-hashed modules.
// The HTML, game state and all other routes stay with the browser.
const scope = self.registration.scope;
const shared = new Map();
const bypass = new Set(['no-store', 'no-cache', 'reload']);
const lifetime = 60000;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => {
  // Overlap the shader download with the first engine parse on a new install.
  read(shader);
  read(index);
  event.waitUntil(self.clients.claim());
});

// Page and worker requests can use separate HTTP caches. Join their reads
// only during this startup. In particular, never persist an unversioned URL.
function read(path) {
  const now = Date.now();
  const prior = shared.get(path);
  if (prior && now < prior.expires) return prior.promise;
  const promise = fetch(new URL(path, scope)).then(async response => {
    if (!response.ok || response.redirected || response.status !== 200) return null;
    const type = response.headers.get('content-type');
    if (!type || type.includes('text/html') || /no-store/i.test(response.headers.get('cache-control'))) return null;
    return { bytes: await response.arrayBuffer(), type };
  }).catch(() => null);
  const entry = { promise, expires: now + lifetime };
  shared.set(path, entry);
  const discard = () => {
    if (shared.get(path) === entry) shared.delete(path);
  };
  promise.then(value => { if (!value) discard(); });
  setTimeout(discard, lifetime);
  return promise;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  if (request.mode === 'navigate') {
    shared.clear();
    // A controlled navigation without respondWith bypasses WebKit's HTTP
    // cache. Preserve request.cache (especially on explicit reload) and
    // leave retry, reset, challenge and unrelated URLs to the host.
    if (request.url === scope || request.url === scope + 'index.html') {
      event.respondWith(fetch(request));
    }
    return;
  }
  if (bypass.has(request.cache) || request.headers.has('range') ||
      request.headers.has('authorization') || request.destination === 'document') return;
  const path = request.url.slice(scope.length);
  if (/^assets\/[a-f0-9-]{36}\.pack\.json$/.test(path)) {
    // Same WebKit behavior for the unversioned pack descriptors. Forward
    // the original request, with no copy in worker memory or Cache Storage.
    event.respondWith(fetch(request));
  } else if (Object.hasOwn(modules, path)) {
    event.respondWith(new Response(modules[path], { headers: { 'Content-Type': 'text/javascript' } }));
  } else if (path === shader || path === index || path === engine) {
    event.respondWith(read(path).then(file => file
      ? new Response(file.bytes, { headers: { 'Content-Type': file.type } })
      : fetch(request)));
  }
});

// Honor the host's recovery protocol. No storage, cookies or saves to purge.
self.addEventListener('message', event => {
  const data = event.data;
  if (data?.kind !== 'forgeax-startup-cache' || data.project !== 'undrawn' ||
      data.protocol !== 'forgeax-startup-cache/1') return;
  if (data.action === 'reset') shared.clear();
  else if (data.action !== 'prepare') return;
  event.ports[0]?.postMessage({ protocol: data.protocol, ok: true });
});
