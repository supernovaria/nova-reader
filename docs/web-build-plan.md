# One codebase for the extension and the web reader: plan

Status: approved after two Fable review rounds (16 Dec 2026). Read `AGENTS.md` first.

## Goal

One branch of `github.com/supernovaria/nova-reader` holds everything needed for both the Chrome
extension and the web reader (PWA at supernovaria.github.io/nova-reader), so every change ships to
both. The web reader becomes a build of this codebase, with the same engine, modes, settings, keys and
look as the extension's reader tab.

## Where things stand

- **Extension:** branch `extension` (this checkout), v3.2.1. Preact + signals, esbuild
  (`scripts/build.mjs` -> `dist/`), Vitest. Entry points in `src/entrypoints/`.
- **Old web reader:** preserved on branch **`page-v1`** (pushed, includes the owner's previously
  uncommitted skip-citations work). `main` still holds the same site minus that WIP and is what
  GitHub Pages serves (legacy "deploy from branch", `main` `/`). Plain JS, ~3,200 lines.
  It offers: paste box for a URL or text (Ctrl+Enter), URL fetching through public CORS proxies
  (allorigins, corsproxy.io), plain text / Markdown with inline images and links, a PWA
  `share_target` (GET `title`/`text`/`url` to `index.html`), settings in `localStorage`
  (`novaReaderSettings`), offline caching in `sw.js`, RSVP-centred reading.
- **Nothing in the engine, ingestion (HTML/Defuddle, Markdown, PDF, EPUB) or UI is Chrome-bound**
  except a handful of storage / messaging calls:
  - `storage/settings-store.ts` (14), `storage/stats-store.ts` (9), `ui/feedback/reading-stats.ts`
    (5), `storage/pending-play.ts` (2): `chrome.storage` sync/local + `onChanged`.
  - `storage/storage-client.ts`: document DB calls are RPCs to the background worker
    (`NOVA_DB_RPC`); the store itself (`idb-store.ts`) is plain IndexedDB.
  - `ingestion/client-ingest.ts`: worker URL from `chrome.runtime.getURL`.
  - `ui/ReaderApp.tsx:418`: one runtime message (show-on-page only).
  - Extension-only entry points (background, content, popup, side panel, options, context menu) are
    not built for the web.

## Target layout (one branch)

```
manifest.json            extension manifest (owner loads the unpacked extension from the repo root)
src/platform/            the seam: types.ts, index.ts (platform/setPlatform), chrome.ts, web.ts, noop.ts
src/entrypoints/web.tsx  web app entry; web.html -> dist-web/index.html
src/web/app|fetch/       start screen, library, routing; URL fetch + proxy + arXiv
src/web/share.ts, v1-import.ts
src/web/pwa/             service worker, web manifest, icons, reader.html stub
scripts/build.mjs        --target ext (default) | web | all ; web writes dist-web/
.github/workflows/web.yml build + test + deploy dist-web to Pages (inactive until the owner switches)
```

One version (package.json + manifest.json, as today); the web build shows it in its menu.

## The platform seam (frozen before phase 1; revised after the Fable review)

```ts
// src/platform/types.ts
export type AreaName = 'sync' | 'local';
export interface StorageArea {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}
export type StorageChanges = Record<string, { oldValue?: unknown; newValue?: unknown }>;
export interface Platform {
  kind: 'extension' | 'web';
  storage: Record<AreaName, StorageArea>;
  /** Changes from this and other contexts; fires only when a value actually changed */
  onStorageChanged(cb: (area: AreaName, changes: StorageChanges) => void): () => void;
  /** Serialised stats writer (extension: NOVA_STATS_ADD to the background; web: Web Locks + direct write) */
  addStats(delta: StatsDelta): Promise<void>;
  /** URL of the ingest worker (the only bundled asset resolved at runtime; fonts are relative CSS) */
  workerUrl(): string;
}
export function platform(): Platform;
// Resolution: setPlatform() value if set; else chrome impl when chrome.storage?.sync exists
// (never `typeof chrome`: window.chrome exists on ordinary Chrome pages); else a no-op platform
// (never the web one: jsdom has localStorage and tests would leak state).
// web.tsx calls setPlatform(web) before initSettingsStore(); no shared module calls platform()
// at import time.
```

- **No `send()`:** the only runtime message in shared UI is show-on-page, and `ReaderApp` already
  takes `onShowOnPage`; the web passes a handler that opens the original (text-fragment URL).
- **Surface:** the web passes `surface="tab"`; `ReaderSurface` is not extended (it feeds
  `preferredSurface` and `shell.css`). `platform().kind` decides web-only behaviour;
  `preferredSurface`, `windowWidth`/`windowHeight` and other extension-only settings get a new
  descriptor field `platforms: ['extension']`, filtered out (hidden, not disabled) by the settings UI,
  its search and the simple panel (`enabledWhen` only sees settings and only disables).
- **Chrome side stays per-context:** `storage-client.ts` keeps direct IndexedDB on extension pages
  and RPC from the content script; the background keeps writing stats directly. The web uses
  `idb-store` directly (`isExtensionOrigin()` is false on https, so add a `platform().kind` branch).
- **Library:** the list is `getRecentSessions` (sessions already hold title, URL, tokenIndex,
  totalTokens, updatedAt; capped by `MAX_RECENT_SESSIONS`), not a scan of documents (they carry full
  token arrays and are LRU-evicted). Add `deleteDocument(id)` that also removes its session and
  highlights. Page-only: no `DbRpcCall` entries. Web calls `navigator.storage.persist()` once.
- **Web storage:** `localStorage` (JSON per key, prefix `nova:sync:` / `nova:local:`); change events
  from the `storage` event (other tabs) plus a local notify for the writing tab; no BroadcastChannel
  (it would double-fire). Keep the echo-guard semantics `settings-store.ts` relies on.
- **Version:** esbuild `define` `__NOVA_VERSION__` from package.json for both builds.
- **Leak check:** a post-build script (not a Vitest build) greps `dist-web/**/*.js` for
  `chrome.runtime` / `chrome.storage` property accesses; plus an ESLint-free source test that
  ignores comments and `chrome.*` type positions, allowed only in `src/platform/chrome.ts`,
  `src/storage/*` Chrome branches and extension-only entry points.
- Existing tests that stub `chrome` keep working because the platform auto-detects it.

## Web app

1. **Start screen** (new UI; options rendered, owner picks): paste box (URL, text or Markdown;
   Ctrl+Enter), Open file + drag-and-drop (HTML, Markdown, TXT, PDF, EPUB), recent documents with
   progress and delete, stats, settings, version.
2. **Reader:** `ReaderApp` (`surface="tab"`), `onShowOnPage` opens the original. Library button and
   browser history (`#doc=<id>`) to return; reload restores.
3. **URL fetching (new work, no existing path):** the extension never fetches; it captures the live
   DOM. The web adds `fetch -> ingestHtml(html, { url })` with `<base href>` for relative URLs:
   direct fetch first, then a configurable proxy list (allorigins, corsproxy.io), clear failure
   message with "paste the text instead". New feature: arXiv `abs/<id>` and `pdf/<id>` links read
   `arxiv.org/html/<id>` when it exists. Needs fixtures (saved arXiv / blog HTML) and a real-browser
   check that Defuddle on fetched HTML matches the live-DOM path. Own proxy: owner decision.
4. **Share target:** GET `title`, `text`, `url` as today; a URL inside `text` is extracted (Android).
   iOS has no share target (noted in the info, nothing to build).
5. **v1 settings import (once, never writes the old key):** `wpm`, font size, `skipCitations`,
   `textColor`/`backgroundColor` mapped to the nearest theme (light/dark); v1 key bindings are
   skipped on purpose (the new keymap differs).

## v1 migration (same origin, installed PWAs)

- The old `sw.js` caches `reader.js`, `reader.css`, `settings.js`, `reader.html` cache-first under
  `nova-reader-v2.x`. The new build emits none of those names (assets under `app/`), keeps `sw.js` at
  the same path so it replaces the old worker, deletes every old cache on activate, and ships a tiny
  `reader.html` that redirects to `./`.
- Keep the manifest identity: `start_url: ./index.html`, the same `scope`, `id`, icon file names and
  the `share_target` shape, so installed apps and share entries keep working.
- Service worker: precache list generated from esbuild's metafile (hashed chunks with
  `splitting`), cache name includes the version, navigations match with `ignoreSearch` so
  `?url=` / `#doc=` work offline. pdf.js / EPUB loaded lazily.

## Browsers

Web build target `es2020` (Chrome/Edge 100+, Firefox 115+, Safari 16.4+); extension stays
`chrome128`. CSS Highlight API is missing in Firefox < 140: the sentence wash degrades to nothing
there (word pill still works); check module workers on Safari/Firefox (classic worker fallback).

## Deployment (owner decides the switch)

- `.github/workflows/web.yml`: typecheck, tests, `build --target web`, upload `dist-web` as a Pages
  artifact, deploy job. The `github-pages` environment only allows deploying from custom branch
  policies (currently `main`), and Pages is still "deploy from branch: main", so nothing deploys
  until the owner switches Pages to GitHub Actions and the unified branch is `main`.
- End state (owner's call): `extension` becomes `main` (the old site stays on `page-v1`), Pages
  source -> GitHub Actions. Pushing to `main` is blocked for agents by a hook; the owner does it.

## Work breakdown (agents, disjoint files)

| Phase | Agent | Scope (files) | Depends on |
|---|---|---|---|
| 0 | orchestrator | plan, Fable review, frozen: seam types, `dist-web` layout, DB additions, surface rule | - |
| 0 | options agent | start-screen options artifact | - |
| 1 | seam | `src/platform/*`, `src/storage/*`, `reading-stats.ts`, `client-ingest.ts`, `setting-descriptors.ts` + settings UI (`platforms` field), version define in `scripts/build.mjs` (before 2a takes that file over), `deleteDocument`, source leak test | 0 |
| 2a | web app | `scripts/build.mjs` (web target, output contract below), `src/entrypoints/web.*`, `src/web/app/*` (start screen, library, routing), `src/web/fetch/*` (fetch + proxy + arXiv), `src/web/share.ts`, `src/web/v1-import.ts` | 1 + pick |
| 2b | PWA + deploy | `src/web/pwa/*` (sw, manifest, icons, reader.html stub), `scripts/check-web.mjs` (leak + precache check), `.github/workflows/web.yml` | 1, output contract |
| 3a | touch input | wake-on-touch for HUD/bar, v1 gestures (tap play/pause, hold freeze, horizontal swipe WPM), long-press for the context menu, tap-to-open cards | 2a |
| 3b | narrow layout | bar/HUD/outline/sheets at 390 px, start screen narrow layout | 3a |
| 4 | verify | headless Chrome desktop + 390 px, parity checklist vs `page-v1`, served under `/nova-reader/`, offline, v1-SW upgrade | 2-3 |
| 4 | review | Fable code review of the whole diff | 2-3 |

**`dist-web` output contract:** `index.html`, `sw.js`, `manifest.json`, `reader.html` (redirect),
`icon-192.png`, `icon-512.png`, `app/*.js|css` (hashed chunks), `app/fonts/*`, `app/fonts-<hash>.css`,
`app/ingest.worker-<hash>.js` (its path reaches the entry as the `__NOVA_WEB_WORKER__` define) and
its lazy `app/worker-chunk-<hash>.js` chunks (pdf.js), `precache.json` (written by build.mjs from the
metafile; lists every chunk, lazy ones included, so the reader and PDFs work offline). The entry loads
only the start screen; the reader, the extractors and the settings/stats panels are `import()`ed
(`src/web/app/lazy.ts`), and index.html's `<meta name="nova-preload">` lists the reader's and
extractors' chunks for `modulepreload` when a document is opening. `check-web` checks that every
import resolves to a precached file and that the entry's static closure stays under its budget.
All URLs relative; nothing the app loads
keeps one name across deploys except `index.html`, `sw.js`, `manifest.json`, `reader.html` and icons.

Each phase: typecheck, all tests, both builds; commit on `extension`; push to `extension` after review.
Version 3.3.0 when the web build lands.

## Parity checklist (old site -> new web build)

- [ ] paste URL -> article; paste text; paste Markdown with `![img](url)` and links
- [ ] Ctrl+Enter starts reading; share target with url / text / title (incl. URL inside text)
- [ ] works offline after first load; installable (manifest + SW)
- [ ] settings survive reload; v1 WPM/theme imported once
- [ ] served from a subpath (`/nova-reader/`): all asset URLs relative

## Risks

- Fetched HTML lacks the live DOM the overlay uses (scripts never ran, lazy images); a new path, checked against the live-DOM output.
- Public CORS proxies are flaky and see the URLs read (privacy note in the UI / owner decision).
- `localStorage` has no cross-device sync; stats/settings are per browser.
- Bundle size: pdf.js and fonts; lazy-load pdf.js on the web.
