// @vitest-environment node
// The web build's service worker (src/web/pwa/sw.js, a classic script) run in a VM context with fake
// caches / fetch, plus scripts/check-web.mjs on generated dist-web folders.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

const SCOPE = 'https://example.test/nova-reader/';
const SW_SOURCE = readFileSync(resolve(process.cwd(), 'src/web/pwa/sw.js'), 'utf8');

class FakeCache {
  entries = new Map<string, Response>();
  async addAll(requests: Request[]) {
    const got: [string, Response][] = [];
    for (const r of requests) {
      const res = await (globalThis as any).__fakeFetch(r);
      if (!res.ok) throw new TypeError('bad response ' + r.url);
      got.push([r.url, res]);
    }
    for (const [u, res] of got) this.entries.set(u, res);
  }
  async keys() { return [...this.entries.keys()].map((u) => new Request(u)); }
  async put(req: Request | string, res: Response) {
    if ((globalThis as any).__failPut?.(typeof req === 'string' ? req : req.url)) throw new Error('quota');
    this.entries.set(typeof req === 'string' ? req : req.url, res);
  }
  async match(req: Request | string, opts?: { ignoreSearch?: boolean }) {
    const url = new URL(typeof req === 'string' ? req : req.url);
    if (opts?.ignoreSearch) url.search = '';
    url.hash = '';
    for (const [k, v] of this.entries) {
      const ku = new URL(k);
      if (opts?.ignoreSearch) ku.search = '';
      if (ku.href === url.href) return v.clone();
    }
    return undefined;
  }
}

class FakeCacheStorage {
  map = new Map<string, FakeCache>();
  async open(name: string) {
    if (!this.map.has(name)) this.map.set(name, new FakeCache());
    return this.map.get(name)!;
  }
  async has(name: string) { return this.map.has(name); }
  async delete(name: string) { return this.map.delete(name); }
  async keys() { return [...this.map.keys()]; }
  async match(req: Request | string, opts?: { ignoreSearch?: boolean }) {
    for (const c of this.map.values()) {
      const hit = await c.match(req, opts);
      if (hit) return hit;
    }
    return undefined;
  }
}

interface Harness {
  sw: any;
  caches: FakeCacheStorage;
  files: Map<string, string>;
  setOffline(v: boolean): void;
  fetched: string[];
  claimed: () => number;
  skipped: () => number;
  dispatch(type: string, init?: Record<string, unknown>): Promise<{ response?: Response; responded: boolean }>;
}

function makeSw(files: Record<string, string>, existingCaches: Record<string, Record<string, string>> = {}): Harness {
  const listeners: Record<string, (e: any) => void> = {};
  const store = new FakeCacheStorage();
  for (const [name, entries] of Object.entries(existingCaches)) {
    const c = new FakeCache();
    for (const [u, body] of Object.entries(entries)) c.entries.set(new URL(u, SCOPE).href, new Response(body));
    store.map.set(name, c);
  }
  const served = new Map(Object.entries(files));
  let offline = false;
  let claims = 0;
  let skips = 0;
  const fetched: string[] = [];
  const fakeFetch = async (input: Request | string, init?: { cache?: string }) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    fetched.push(url.pathname + url.search + (init?.cache ? ' [' + init.cache + ']' : ''));
    if (offline) throw new TypeError('Failed to fetch');
    const rel = url.pathname.slice('/nova-reader/'.length) || 'index.html';
    const body = served.get(rel);
    return body === undefined ? new Response('nope', { status: 404 }) : new Response(body, { status: 200 });
  };
  (globalThis as any).__fakeFetch = fakeFetch;
  const self: any = {
    addEventListener: (type: string, fn: (e: any) => void) => { listeners[type] = fn; },
    skipWaiting: () => { skips++; return Promise.resolve(); },
    clients: { claim: () => { claims++; return Promise.resolve(); } },
    registration: { scope: SCOPE },
    location: new URL(SCOPE + 'sw.js'),
  };
  runInNewContext(SW_SOURCE, {
    self, caches: store, fetch: fakeFetch, Request, Response, URL, Promise, Math, JSON, Error, TypeError, Array,
  });
  return {
    sw: self.__novaSw,
    caches: store,
    files: served,
    setOffline: (v) => { offline = v; },
    fetched,
    claimed: () => claims,
    skipped: () => skips,
    async dispatch(type, init = {}) {
      const waits: Promise<unknown>[] = [];
      let response: Promise<Response> | undefined;
      const event = {
        ...init,
        waitUntil: (p: Promise<unknown>) => { waits.push(p); },
        respondWith: (p: Promise<Response>) => { response = p; },
      };
      listeners[type](event);
      const res = response ? await response : undefined;
      // waitUntil may be called while the response promise runs
      for (let i = 0; i < waits.length; i++) await waits[i];
      return { response: res, responded: response !== undefined };
    },
  };
}

function navRequest(url: string) {
  const request = new Request(new URL(url, SCOPE));
  Object.defineProperty(request, 'mode', { value: 'navigate' });
  return { request };
}

const BUILD_1 = {
  'index.html': '<html>app v3 build 1</html>',
  'reader.html': 'redirect',
  'manifest.json': '{}',
  'app/web-AAAA.js': 'js1',
  'app/web-AAAA.css': 'css1',
  'precache.json': JSON.stringify(['index.html', 'reader.html', 'manifest.json', 'app/web-AAAA.js', 'app/web-AAAA.css', 'sw.js', 'precache.json']),
};

describe('service worker helpers', () => {
  it('hashes precache.json text into a stable cache name', () => {
    const { sw } = makeSw(BUILD_1);
    expect(sw.fnv1a('')).toBe('811c9dc5');
    expect(sw.fnv1a('a')).toBe('e40c292c');
    expect(sw.cacheNameFor('["a"]')).toMatch(/^nova-reader-web-[0-9a-f]{8}$/);
    expect(sw.cacheNameFor('["a"]')).toBe(sw.cacheNameFor('["a"]'));
    expect(sw.cacheNameFor('["a"]')).not.toBe(sw.cacheNameFor('["b"]'));
  });

  it('precaches every listed file except the worker and the list, always with index.html', () => {
    const { sw } = makeSw(BUILD_1);
    expect(sw.filesToCache(['./app/x.js', 'sw.js', 'precache.json', 'app/x.js'])).toEqual(['app/x.js', 'index.html']);
    expect(() => sw.filesToCache({ files: [] })).toThrow();
    expect(() => sw.filesToCache([1])).toThrow();
  });

  it("deletes our other caches and v1's, never another app's on the same origin", () => {
    const { sw } = makeSw(BUILD_1);
    expect(
      sw.cachesToDelete(
        ['nova-reader-v2.2', 'nova-reader-web-1', 'nova-reader-web-2', 'nova-reader-web-tmp-3', 'other', 'workbox-precache-v2', 'nova-reader-notes'],
        'nova-reader-web-1',
      ),
    ).toEqual(['nova-reader-v2.2', 'nova-reader-web-2', 'nova-reader-web-tmp-3']);
  });
});

describe('service worker lifecycle', () => {
  it('replaces the v1 worker: precaches on install, deletes v1 caches on activate, claims clients', async () => {
    const h = makeSw(BUILD_1, {
      'nova-reader-v2.2': { 'reader.js': 'old', 'index.html': 'old index' },
      'other-app-cache': { '../other/index.html': 'someone else' },
    });
    await h.dispatch('install');
    expect(h.skipped()).toBe(1);
    const name = h.sw.cacheNameFor(BUILD_1['precache.json']);
    expect(await h.caches.keys()).toEqual(['nova-reader-v2.2', 'other-app-cache', name]);
    await h.dispatch('activate');
    // a foreign cache on the same origin (github.io hosts other sites) survives
    expect(await h.caches.keys()).toEqual(['other-app-cache', name]);
    expect(h.claimed()).toBe(1);
    const cached = [...h.caches.map.get(name)!.entries.keys()].map((u) => u.slice(SCOPE.length)).sort();
    expect(cached).toEqual(['__complete', 'app/web-AAAA.css', 'app/web-AAAA.js', 'index.html', 'manifest.json', 'reader.html']);
  });

  it('never serves from another app\'s cache', async () => {
    const h = makeSw(BUILD_1, { 'other-app-cache': { 'app/web-AAAA.js': 'foreign' } });
    h.files.set('app/web-AAAA.js', 'from network');
    const res = await h.dispatch('fetch', { request: new Request(SCOPE + 'app/web-AAAA.js') });
    expect(await res.response!.text()).toBe('from network');
    h.setOffline(true);
    await expect(h.dispatch('fetch', navRequest('index.html'))).resolves.toBeDefined();
    expect(await h.caches.keys()).toEqual(['other-app-cache']);
  });

  it('a cache whose copy was interrupted is never used and is cleaned up', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    await h.dispatch('activate');
    const good = h.sw.cacheNameFor(BUILD_1['precache.json']);
    // Leftovers of a killed worker: a temp cache and a final-named cache without the marker
    const list2 = JSON.stringify(['index.html', 'app/web-BBBB.js']);
    const half = h.sw.cacheNameFor(list2);
    (await h.caches.open(half)).entries.set(SCOPE + 'index.html', new Response('half'));
    (await h.caches.open('nova-reader-web-tmp-deadbeef')).entries.set(SCOPE + 'index.html', new Response('tmp'));
    // A fresh worker (no in-memory pointer) must pick the complete cache, not the newer half one
    const fresh = makeSw(BUILD_1);
    fresh.caches.map = h.caches.map;
    expect(await fresh.sw.currentCache()).toBe(good);
    expect(await fresh.sw.isComplete(half)).toBe(false);
    // and a deploy whose cache name matches the half one refills it instead of trusting it
    fresh.files.set('index.html', 'build 2');
    fresh.files.set('app/web-BBBB.js', 'js2');
    fresh.files.set('precache.json', list2);
    await fresh.dispatch('fetch', navRequest('index.html'));
    expect(await fresh.caches.keys()).toEqual([half]);
    expect(await fresh.sw.isComplete(half)).toBe(true);
    fresh.setOffline(true);
    const { response } = await fresh.dispatch('fetch', navRequest('index.html'));
    expect(await response!.text()).toBe('build 2');
  });

  it('a copy that fails half way leaves neither the temp nor the final cache', async () => {
    const h = makeSw(BUILD_1);
    (globalThis as any).__failPut = (url: string) => url.endsWith('app/web-AAAA.js');
    try {
      await expect(h.dispatch('install')).rejects.toThrow();
    } finally {
      (globalThis as any).__failPut = undefined;
    }
    expect(await h.caches.keys()).toEqual([]);
  });

  it('a failed install leaves no half-filled cache', async () => {
    const h = makeSw({ ...BUILD_1, 'precache.json': JSON.stringify(['index.html', 'app/missing.js']) });
    await expect(h.dispatch('install')).rejects.toThrow();
    expect(await h.caches.keys()).toEqual([]);
  });

  it('serves the app shell offline for any navigation in scope, ignoring the query', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    await h.dispatch('activate');
    h.setOffline(true);
    for (const url of ['index.html?url=x', './', '?url=https%3A%2F%2Fa.b', 'reader.html']) {
      const { response } = await h.dispatch('fetch', navRequest(url));
      expect(response, url).toBeDefined();
      const body = await response!.text();
      expect(body, url).toBe(url === 'reader.html' ? 'redirect' : BUILD_1['index.html']);
    }
  });

  it('is network-first for navigations and cache-first for same-origin assets', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    await h.dispatch('activate');
    h.files.set('index.html', 'fresh index');
    h.fetched.length = 0;
    const nav = await h.dispatch('fetch', navRequest('index.html'));
    expect(await nav.response!.text()).toBe('fresh index');
    // revalidates past the HTTP cache (Pages: max-age=600), then re-reads precache.json
    expect(h.fetched).toEqual(['/nova-reader/index.html [no-cache]', '/nova-reader/precache.json [no-store]']);
    h.fetched.length = 0;
    const asset = await h.dispatch('fetch', { request: new Request(SCOPE + 'app/web-AAAA.js') });
    expect(await asset.response!.text()).toBe('js1');
    expect(h.fetched).toEqual([]);
  });

  it('leaves cross-origin and non-GET requests to the network', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    expect((await h.dispatch('fetch', { request: new Request('https://api.allorigins.win/raw?url=x') })).responded).toBe(false);
    expect((await h.dispatch('fetch', { request: new Request(SCOPE + 'x', { method: 'POST', body: 'a' }) })).responded).toBe(false);
  });

  it('picks up a new deploy on the next online navigation even though sw.js did not change', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    await h.dispatch('activate');
    const oldName = h.sw.cacheNameFor(BUILD_1['precache.json']);
    const list2 = JSON.stringify(['index.html', 'app/web-BBBB.js']);
    h.files.set('index.html', 'build 2');
    h.files.set('app/web-BBBB.js', 'js2');
    h.files.set('precache.json', list2);
    await h.dispatch('fetch', navRequest('index.html'));
    const newName = h.sw.cacheNameFor(list2);
    expect(newName).not.toBe(oldName);
    expect(await h.caches.keys()).toEqual([newName]);
    h.setOffline(true);
    const { response } = await h.dispatch('fetch', navRequest('index.html?url=y'));
    expect(await response!.text()).toBe('build 2');
  });

  it('keeps the current cache when the refresh fails', async () => {
    const h = makeSw(BUILD_1);
    await h.dispatch('install');
    h.files.set('precache.json', JSON.stringify(['index.html', 'app/gone.js']));
    await h.dispatch('fetch', navRequest('index.html'));
    expect(await h.caches.keys()).toEqual([h.sw.cacheNameFor(BUILD_1['precache.json'])]);
  });
});

describe('scripts/check-web.mjs', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  function site(extra: Record<string, string> = {}, omit: string[] = []) {
    const root = mkdtempSync(join(tmpdir(), 'nova-check-web-'));
    dirs.push(root);
    const files: Record<string, string> = {
      'index.html': '<link rel="manifest" href="manifest.json"><link rel="stylesheet" href="./app/fonts-F1.css"><script type="module" src="app/web-A.js"></script>',
      'sw.js': 'self.addEventListener("fetch", () => {})',
      'manifest.json': readFileSync(resolve(process.cwd(), 'src/web/pwa/manifest.json'), 'utf8'),
      'reader.html': '<meta http-equiv="refresh" content="0; url=./">',
      'icon-192.png': 'png',
      'icon-512.png': 'png',
      'app/web-A.js': 'const w = new Worker(new URL("app/ingest.worker-W1.js", document.baseURI)); fetch("precache.json");',
      'app/web-A.css': 'a{}',
      'app/fonts-F1.css': '@font-face { src: url(fonts/a.woff2) }',
      'app/fonts/a.woff2': 'font',
      'app/ingest.worker-W1.js': 'postMessage(1)',
      ...extra,
    };
    for (const f of omit) delete files[f];
    if (!('precache.json' in extra)) files['precache.json'] = JSON.stringify(Object.keys(files).filter((f) => f !== 'precache.json'));
    for (const [f, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), body);
    }
    return root;
  }
  function check(root: string) {
    const r = spawnSync('node', [resolve(process.cwd(), 'scripts/check-web.mjs'), root], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  }

  it('passes a build that follows the contract', () => {
    const r = check(site());
    expect(r.out).toContain('check-web: ok');
    expect(r.code).toBe(0);
  });

  it.each<[string, () => string, string]>([
    ['a missing contract file', () => site({}, ['reader.html']), 'missing contract file: reader.html'],
    ['an un-hashed worker', () => site({ 'app/ingest.worker.js': 'x' }), 'un-hashed file would be served stale across deploys: app/ingest.worker.js'],
    ['an un-hashed fonts.css', () => site({ 'app/fonts.css': 'x' }), 'un-hashed file would be served stale across deploys: app/fonts.css'],
    ['no hashed worker', () => site({}, ['app/ingest.worker-W1.js']), 'missing contract file: app/ingest.worker-<hash>.js'],
    ['a worker the app does not name', () => site({ 'app/web-A.js': 'fetch("precache.json")' }), 'no app script names the worker'],
    ['a fonts.css index.html does not link', () => site({ 'index.html': '<script type="module" src="app/web-A.js"></script>' }), 'index.html does not link app/fonts-F1.css'],
    ['chrome.storage in JS', () => site({ 'app/web-B.js': 'chrome.storage.local.get()' }), 'chrome.storage'],
    ['chrome?.runtime in JS', () => site({ 'app/web-B.js': 'x=chrome?.runtime?.id' }), 'chrome?.runtime'],
    ['an absolute href', () => site({ 'index.html': '<script src="/app/web-A.js"></script>' }), 'root-absolute'],
    ['an absolute CSS url', () => site({ 'app/web-A.css': 'a{background:url("/x.png")}' }), 'root-absolute'],
    ['an absolute fetch', () => site({ 'app/web-B.js': 'fetch("/precache.json")' }), 'root-absolute'],
    ['a v1 file name', () => site({ 'reader.js': 'old' }), 'v1 file name still emitted (the old service worker cached it): reader.js'],
    ['a precache entry that does not exist', () => site({ 'precache.json': '["index.html","app/gone.js"]' }), 'missing file: app/gone.js'],
    ['a precache.json that is not an array', () => site({ 'precache.json': '{"files":[]}' }), 'not an array'],
    ['an import of a chunk that does not exist', () => site({ 'app/web-B.js': 'import{a}from"./chunk-X.js";import("./chunk-Y.js")' }), 'app/web-B.js imports app/chunk-X.js, which does not exist'],
    ['a lazy worker chunk missing from the precache', () => {
      const root = site({ 'app/ingest.worker-W1.js': 'await import("./worker-chunk-P.js")', 'app/worker-chunk-P.js': 'export const pdf = 1' });
      const list = JSON.parse(readFileSync(join(root, 'precache.json'), 'utf8')) as string[];
      writeFileSync(join(root, 'precache.json'), JSON.stringify(list.filter((f) => f !== 'app/worker-chunk-P.js')));
      return root;
    }, 'imports app/worker-chunk-P.js, which precache.json does not list'],
    ['a preloaded chunk that does not exist', () => site({ 'index.html': '<link rel="stylesheet" href="./app/fonts-F1.css"><meta name="nova-preload" content="./app/chunk-R.js" /><script type="module" src="app/web-A.js"></script>' }), 'index.html preloads app/chunk-R.js, which does not exist'],
    ['an entry over the eager budget', () => site({ 'app/web-A.js': `import"./chunk-Big.js";new Worker(new URL("app/ingest.worker-W1.js", document.baseURI))`, 'app/chunk-Big.js': `/*${'x'.repeat(210_000)}*/` }), 'bytes of script before the start screen'],
  ])('fails on %s', (_label, make, message) => {
    const r = check(make());
    expect(r.code).toBe(1);
    expect(r.out).toContain(message);
  });

  it('accepts lazy chunks that exist and are precached', () => {
    const r = check(site({ 'app/web-A.js': 'import"./chunk-S.js";import("./chunk-L.js");new Worker(new URL("app/ingest.worker-W1.js", document.baseURI))', 'app/chunk-S.js': 's', 'app/chunk-L.js': 'l' }));
    expect(r.out).toContain('check-web: ok');
    expect(r.out).toContain('entry ');
  });

  it('allows protocol-relative and remote URLs', () => {
    const r = check(site({ 'app/web-B.js': 'fetch("//cdn.example/x"); fetch("https://api.allorigins.win/raw")' }));
    expect(r.code).toBe(0);
  });
});
