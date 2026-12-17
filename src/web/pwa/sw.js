/* Nova Reader web build: service worker (classic script, copied verbatim into dist-web/).
 *
 * It lives at the same path as the v1 site's sw.js (`<scope>/sw.js`), so installing it replaces the
 * old worker; skipWaiting + clients.claim make that happen on the first visit after the deploy.
 *
 * Versioning: this file is copied byte for byte, so it carries no build version. Instead the build
 * writes `precache.json` (a JSON array of the relative paths of every emitted file) and the cache
 * name is `nova-reader-web-<FNV-1a hash of precache.json's text>`. Hashed chunk names make that
 * text change with every build whose output changed.
 *
 * Because the browser only re-installs a worker whose own bytes changed, a deploy that leaves this
 * file untouched would never reach `install` again. So besides install, every successful online
 * navigation re-reads precache.json (no-store) in the background; when its hash differs from the
 * current cache, the new file set is cached under the new name and our other caches are deleted.
 * Navigations are network-first anyway, so an online reader always gets the new index.html; the
 * refresh only matters for the next offline start.
 *
 * Routing: navigations network-first, falling back to the cached index.html (ignoreSearch, so
 * `index.html?url=…#doc=…` and the bare scope URL work offline); same-origin GETs cache-first;
 * cross-origin requests (CORS proxies, images) are left to the network.
 *
 * CacheStorage is per origin, and supernovaria.github.io hosts other sites: only caches this app
 * owns (`nova-reader-web-*`, v1's `nova-reader-v<digit>…`) are ever deleted.
 *
 * Filling is atomic: files go into `nova-reader-web-tmp-<hash>`, are copied into
 * `nova-reader-web-<hash>`, and a `__complete` marker entry is written last. A cache without the
 * marker (the worker was killed mid-copy) is never used and is deleted with the other old caches.
 */
'use strict';

var CACHE_PREFIX = 'nova-reader-web-';
var TMP_PREFIX = CACHE_PREFIX + 'tmp-';
var V1_CACHE_RE = /^nova-reader-v\d/;
var COMPLETE_MARKER = '__complete';
var PRECACHE_URL = 'precache.json';
/** Files the build lists but that must not be precached (the worker itself, the manifest of files). */
var SKIP = { 'sw.js': true, 'precache.json': true };

/** In-memory pointer to the active cache; lost when the worker sleeps, then found by `currentCache`. */
var activeCacheName = null;
var refreshing = null;

/** 32-bit FNV-1a of a string, as 8 hex digits. Stable across runs; collisions are irrelevant here. */
function fnv1a(text) {
  var h = 0x811c9dc5;
  for (var i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ('0000000' + h.toString(16)).slice(-8);
}

function cacheNameFor(precacheText) {
  return CACHE_PREFIX + fnv1a(precacheText);
}

/** Relative paths to precache, from precache.json's parsed value. Rejects anything that is not a list of strings. */
function filesToCache(list) {
  if (!Array.isArray(list)) throw new Error('precache.json is not an array');
  var out = [];
  for (var i = 0; i < list.length; i++) {
    var f = list[i];
    if (typeof f !== 'string' || !f) throw new Error('precache.json has a non-string entry');
    f = f.replace(/^\.\//, '');
    if (SKIP[f] || out.indexOf(f) !== -1) continue;
    out.push(f);
  }
  if (out.indexOf('index.html') === -1) out.push('index.html');
  return out;
}

/** True for caches this app created: ours (complete, incomplete or temporary) and v1's. */
function isOwnCache(key) {
  return key.indexOf(CACHE_PREFIX) === 0 || V1_CACHE_RE.test(key);
}

/** Caches to delete once `keep` is complete: our other caches and v1's `nova-reader-v2.x`; never another app's. */
function cachesToDelete(keys, keep) {
  return keys.filter(function (k) { return k !== keep && isOwnCache(k); });
}

function scopeUrl(path) {
  return new URL(path, self.registration.scope).href;
}

function readPrecache() {
  return fetch(scopeUrl(PRECACHE_URL), { cache: 'no-store' }).then(function (res) {
    if (!res.ok) throw new Error('precache.json: HTTP ' + res.status);
    return res.text();
  }).then(function (text) {
    return { name: cacheNameFor(text), files: filesToCache(JSON.parse(text)) };
  });
}

function markerUrl() {
  return scopeUrl(COMPLETE_MARKER);
}

/** True when cache `name` exists and carries the `__complete` marker. */
function isComplete(name) {
  return caches.has(name).then(function (has) {
    if (!has) return false;
    return caches.open(name).then(function (cache) {
      return cache.match(markerUrl()).then(function (hit) { return !!hit; });
    });
  });
}

/**
 * Fill cache `name` with `files` (bypassing the HTTP cache): download into a temporary cache, copy
 * every entry into `name`, then write the `__complete` marker. On failure both are removed.
 */
function fillCache(name, files) {
  var tmpName = TMP_PREFIX + name.slice(CACHE_PREFIX.length);
  return caches.delete(tmpName).then(function () {
    return caches.delete(name);
  }).then(function () {
    return caches.open(tmpName);
  }).then(function (tmp) {
    var requests = files.map(function (f) { return new Request(scopeUrl(f), { cache: 'reload' }); });
    return tmp.addAll(requests).then(function () { return tmp.keys(); }).then(function (keys) {
      return caches.open(name).then(function (cache) {
        return Promise.all(keys.map(function (req) {
          return tmp.match(req).then(function (res) { return cache.put(req, res); });
        })).then(function () {
          return cache.put(markerUrl(), new Response('ok'));
        });
      });
    });
  }).then(function () {
    return caches.delete(tmpName);
  }, function (err) {
    return Promise.all([caches.delete(tmpName), caches.delete(name)]).then(function () { throw err; });
  });
}

function deleteOtherCaches(keep) {
  return caches.keys().then(function (keys) {
    return Promise.all(cachesToDelete(keys, keep).map(function (k) { return caches.delete(k); }));
  });
}

/** The active cache's name: the in-memory pointer, else the newest complete `nova-reader-web-*` cache. */
function currentCache() {
  if (activeCacheName) return Promise.resolve(activeCacheName);
  return caches.keys().then(function (keys) {
    var ours = keys.filter(function (k) { return k.indexOf(CACHE_PREFIX) === 0 && k.indexOf(TMP_PREFIX) !== 0; });
    return Promise.all(ours.map(isComplete)).then(function (complete) {
      var found = null;
      for (var i = ours.length - 1; i >= 0; i--) {
        if (complete[i]) { found = ours[i]; break; }
      }
      activeCacheName = found;
      return found;
    });
  });
}

/** Re-read precache.json; when it changed, cache the new file set and drop every other cache. */
function refreshPrecache() {
  if (refreshing) return refreshing;
  refreshing = readPrecache().then(function (p) {
    return isComplete(p.name).then(function (has) {
      if (has) {
        activeCacheName = p.name;
        return deleteOtherCaches(p.name);
      }
      return fillCache(p.name, p.files).then(function () {
        activeCacheName = p.name;
        return deleteOtherCaches(p.name);
      });
    });
  }).catch(function () { /* offline or a half-deployed site: keep what we have */ })
    .then(function () { refreshing = null; });
  return refreshing;
}

/** Look `request` up in our active cache only (never in another app's caches on this origin). */
function matchCached(request, options) {
  return currentCache().then(function (name) {
    if (!name) return undefined;
    return caches.open(name).then(function (cache) { return cache.match(request, options); });
  });
}

function handleNavigation(event) {
  var request = event.request;
  // `no-cache` revalidates with the server: GitHub Pages sends max-age=600, and a plain fetch would
  // serve the previous deploy's HTML (or v1's index.html) from the HTTP cache for up to 10 minutes.
  return fetch(request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    if (res.ok) event.waitUntil(refreshPrecache());
    return res;
  }).catch(function () {
    return matchCached(request, { ignoreSearch: true }).then(function (hit) {
      return hit || matchCached(scopeUrl('index.html'), { ignoreSearch: true });
    }).then(function (hit) {
      return hit || Response.error();
    });
  });
}

function handleAsset(request) {
  return matchCached(request).then(function (hit) {
    return hit || fetch(request);
  });
}

self.addEventListener('install', function (event) {
  self.skipWaiting();
  event.waitUntil(readPrecache().then(function (p) {
    return fillCache(p.name, p.files).then(function () { activeCacheName = p.name; });
  }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(currentCache().then(function (name) {
    // Without a complete cache of ours (should not happen after install) keep everything.
    return name ? deleteOtherCaches(name) : undefined;
  }).then(function () {
    return self.clients.claim();
  }));
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // proxies, images: network only
  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(event));
    return;
  }
  var path = url.pathname;
  if (/\/(sw\.js|precache\.json)$/.test(path)) return;
  event.respondWith(handleAsset(request));
});

// Exposed for the unit tests (tests/web-sw.test.ts), which run this file in a VM context.
self.__novaSw = {
  fnv1a: fnv1a,
  cacheNameFor: cacheNameFor,
  filesToCache: filesToCache,
  cachesToDelete: cachesToDelete,
  isOwnCache: isOwnCache,
  isComplete: isComplete,
  refreshPrecache: refreshPrecache,
  currentCache: currentCache,
};
