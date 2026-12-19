# Nova Reader code review, December 2026

Reviewed: branch `extension`, HEAD `ecb99c8`, v3.5.2. No source files were changed.
Scope: runtime speed, bundle size, memory, structure, duplication, types, tests, build script.
`AGENTS.md` and `docs/web-build-plan.md` were read first; nothing below asks to undo a decision
recorded there.

Priorities: **P1** do now, **P2** worth it, **P3** maybe. Effort: S (under an hour or two), M (half
a day to a day), L (several days).

## 1. Summary

The three things worth doing first, all measured:

1. **R1** Every reading-session save loads every stored document in full. With 30 small documents
   in the library one save took 215 ms in Chrome, against 7 ms with one document.
2. **R2** Two thirds of `assembleDocument` is `Intl.Segmenter`. An ASCII fast path made it 3.4×
   faster (12,000 words: 291 ms to 85 ms).
3. **R3** The session save is a debounce that playback keeps resetting, so the position is saved
   irregularly while playing. Fix it together with R1.

What turned out **not** to be a problem: the per-word render in Guided and the Reader scroll handler.
I expected `ProseStage` re-rendering on every word to be the main cost and measured it. It costs
about 0.4 to 0.6 ms a word on top of RSVP's 0.8 ms, on a desktop, at 150 to 360 blocks. The
`ProseStage` findings below are therefore about structure, not speed.

## 2. Measurements

Machine: the owner's Windows 11 desktop. Node 26, headless Chrome 159.

### 2.1 Baseline

| What | Result |
|---|---|
| `pnpm exec tsc --noEmit` | clean, 3.1 s |
| `pnpm exec vitest run` | 576 tests, all pass, 11.9 s wall |
| Slowest test file | `integration-reader.test.tsx`, 7.6 s (21 tests) |
| `tsc --noUnusedLocals --noUnusedParameters` | 0 errors |
| `: any` / `as any` / `@ts-ignore` in `src` | 0 |
| `as unknown as` in `src` | 31 (9 in `ProseStage.tsx`) |
| CSS class names not referenced in code | 0 real ones out of 524 (13 hits are built dynamically) |
| TODO / FIXME | 0 |

### 2.2 Bundles (esbuild metafile, same options as `scripts/build.mjs`)

| Output | Bytes | gzip | Main contents |
|---|---|---|---|
| `dist/content.js` (every page) | 644,392 | 188,883 | `src/ui` 331 KB (CSS as text included), Defuddle 100 KB, ingestion 48 KB, engine 42 KB, Readability 34 KB |
| `dist/ingest.worker.js` | 1,324,542 | 404,484 | pdf.js 1,323,702 |
| extension reader page, loaded eagerly | 497,680 | | 14 files |
| popup, loaded eagerly | 263,691 | | includes the 180 KB Defuddle + Readability chunk |
| background worker, loaded eagerly | 140,479 | | includes `marked` chunk, 45 KB |
| options page, loaded eagerly | 77,111 | | |
| `dist-web/app/web-*.js` (entry) | 510,930 | 167,264 | `src/ui` 190 KB, Defuddle 100 KB, Readability 34 KB |
| `dist-web/app/ingest.worker-*.js` | 1,757,784 | 535,642 | pdf.js 1,683,663, `marked` 39 KB |
| `dist-web/app/web-*.css` | 111,780 | 18,265 | |
| fonts (20 files) | 396,900 | | |

`content.js` lazy compile in V8 (Node, `vm.Script`): 11 ms. Its top-level run and per-tab memory
were not measured.

### 2.3 Ingestion and document size (Node, synthetic Markdown)

| Words | Tokens | `assembleDocument` | with ASCII fast path | JSON size | structured clone | `buildPrefixMsArrays` |
|---|---|---|---|---|---|---|
| 5,000 | 5,645 | 143 ms | 62 ms | 2.54 MB | 2.38 MB | 2.4 ms |
| 12,000 | 13,549 | 291 ms | 85 ms | 6.15 MB | 5.76 MB | 7.1 ms |
| 30,000 | 33,524 | 660 ms | 185 ms | 15.36 MB | 14.58 MB | 8.2 ms |
| 100,000 | 111,300 | 1,990 ms | 641 ms | 51.38 MB | 48.62 MB | 23.8 ms |

CPU profile of `assembleDocument`: `countGraphemes` 40.8 %, `segmentGraphemes` 25.7 %, garbage
collection 10.4 %, `populateParenContext` 4.5 %, everything else under 2 % each.

A stored token is about 290 bytes of JSON (18 fields, three of them arrays that are empty for most
words). Of a 6.15 MB document, tokens are 4.18 MB, `chunks2` 1.02 MB, `chunks3` 0.83 MB, blocks 0.11 MB.

### 2.4 Real browser (headless Chrome 159, 1400×900)

A throwaway harness bundled `src/` with esbuild and rendered `ReaderApp` with an in-memory document
(no-op platform, so no extension APIs). This is the harness, not the installed extension.

| Tokens / blocks | Mount | Per word, Guided | Per word, RSVP | Reader scroll frame | Text size step |
|---|---|---|---|---|---|
| 3,379 / 44 | 67 ms | 0.93 ms | 0.85 ms | 0.17 to 0.26 ms | 10.8 ms |
| 13,478 / 149 | 129 ms | 1.17 ms | 0.80 ms | 0.34 to 0.35 ms | 17.7 ms |
| 33,673 / 361 | 320 ms | 1.45 ms | 0.86 ms | 0.25 to 0.48 ms | 29.4 ms |

"Per word" is: set `currentIndex`, let Preact render and commit, force layout; mean of 150 words.
"Scroll frame" is the time in the stage's `requestAnimationFrame` callback, near the top and at 90 %.

IndexedDB, real Chrome, documents of 5,624 tokens (about 2.5 MB each):

| Library | `saveSession` |
|---|---|
| 1 document | 6.7 ms |
| 30 documents | 215.4 ms |

### 2.5 Not measured

- Anything on a phone. Phone CPUs are several times slower; the per-word numbers scale accordingly.
- Defuddle extraction time on a real arXiv page (jsdom's Defuddle errors and falls back, as
  `AGENTS.md` says, so a Node number would mislead).
- The installed extension: the overlay in a shadow root, and the background worker's wake time.
- Memory per tab from the content script.

## 3. Findings

### R1. Every session save reads every stored document (P1, S)

- **Area:** storage.
- **Where:** `src/storage/idb-store.ts:80-126` (`evictLruIfNeeded`, `docStore.getAll()` at line 88),
  called from `saveSession` (line 169) and `saveDocument` (line 138).
- **What is wrong:** eviction needs only each document's id and `meta.createdAt`, but it loads all
  documents with their token arrays. `saveSession` runs whenever playback pauses and 400 ms after
  scrolling stops in Reader. On extension pages and the web app the deserialising happens on the
  page's main thread; for the overlay it happens in the background worker.
- **Proposed change:** in `saveSession`, drop the eviction call (a session save cannot add a
  document). In `saveDocument`, use `docStore.getAllKeys()` plus the sessions (they hold
  `updatedAt`); to keep `createdAt` as a tie-breaker, read it with a key cursor on a new
  `by-created` index, or store it in the session when the document is saved.
- **Benefit (measured):** 215 ms to about 7 ms per save with 30 documents of 5,600 tokens. Real
  papers are two to three times larger, so both the time and the transient memory (75 MB here)
  scale up.
- **Risk:** eviction order changes slightly if `createdAt` is dropped for documents that never
  got a session. A new index needs a `DB_VERSION` bump with an upgrade step.
- **Tests:** only `tests/engine-highlights.test.ts` touches eviction; add one that fills past
  `MAX_RECENT_SESSIONS` and checks which documents go.

### R2. Grapheme counting dominates `assembleDocument` (P1, S)

- **Area:** ingestion.
- **Where:** `src/ingestion/tokenizer.ts:44-57` (`segmentGraphemes`, `countGraphemes`); callers at
  `tokenizer.ts:67, 194, 282, 352` and `complexity.ts:37, 93, 116, 161`.
- **What is wrong:** `Intl.Segmenter` runs several times per token and per chunk candidate. For
  printable ASCII a grapheme is one code unit, so the segmenter does no useful work there.
- **Proposed change:** at the top of both functions, `if (/^[\x20-\x7E]*$/.test(text))` return
  `text.length` or the per-character list. Move both, with the fast path, into one
  `src/shared/graphemes.ts` and use it from the other three segmenter sites as well
  (`ProseStage.tsx:58, 300`, `ui/rsvp/cues.ts:109`, which builds a new `Intl.Segmenter` per call).
- **Benefit (measured, patched scratch bundle):** 12,000 words 291 ms to 85 ms; 100,000 words
  1,990 ms to 641 ms. The content script runs this on the page's main thread
  (`content.ts:258`), and the web URL path runs it on the app's main thread
  (`src/web/app/open-input.ts:34, 109`).
- **Risk:** low. Output is identical for ASCII; other text takes the old path. The tokenizer tests
  cover ORP positions.

### R3. The session save is a debounce that playback keeps resetting (P1, S; do with R1)

- **Area:** engine.
- **Where:** `src/engine/reader-engine.ts:1627-1636` (`scheduleSessionSave`), called on every tick
  at line 1590.
- **What is wrong:** each word clears and restarts a 400 ms timer. At 300 WPM words come every
  200 ms, so the timer only fires when a single word is held longer than 400 ms (some sentence
  ends) or on pause. The web app saves on `pagehide` (`WebApp.tsx:141`); the extension reader page
  (`entrypoints/reader.tsx`) and side panel have no such handler and never call `engine.dispose()`.
  A crash or a closed tab during playback can lose the place back to the last save.
- **Proposed change:** make it a throttle: keep the pending timer if one exists, with a longer
  interval (2 to 5 s) while playing. Add a `pagehide` flush to `reader.tsx` and `sidepanel.tsx`.
- **Benefit:** position survives a closed tab. Estimated, not reproduced: I did not close a tab
  mid-playback in the installed extension. `autoPauseOnBlur` (default on) may already save on
  `visibilitychange` in most cases.
- **Risk:** without R1 this makes things worse, because each save then costs R1's full read.

### R4. The content script puts the whole reader on every page (P2, M)

- **Area:** extension startup, memory.
- **Where:** `manifest.json` (`content_scripts`, `<all_urls>`, `document_idle`),
  `src/entrypoints/content.ts:1-22`.
- **What is wrong:** `content.js` is 644 KB (189 KB gzip): `ReaderApp`, the engine, Defuddle,
  Readability and eight stylesheets as strings. A page that never opens the reader needs only the
  right-click probe (`content.ts:202-230`), the message listener and `revealTextInPage`.
- **Proposed change:** split into a small always-on script (probe, message router, reveal) and a
  reader bundle that the background injects on the first `NOVA_EXTRACT_PAGE` /
  `NOVA_OPEN_OVERLAY`. The background already injects `dist/content.js` with
  `chrome.scripting.executeScript` as a fallback (`background.ts:118-121, 235-238`), so the
  mechanism and the `scripting` permission exist.
- **Benefit:** measured 11 ms of compile per page load avoided on a desktop; the memory saved per
  tab is an estimate (the source text alone is 644 KB per tab). The always-on script should be a
  few KB.
- **Risk:** `executeScript` needs host access. Launches come from a command, a context-menu click
  or the popup, all of which grant `activeTab`; a launch path without a user gesture would fail and
  fall back to the reader window. `tests/styles.test.ts` checks the stylesheet list in
  `content.ts` and must follow the move. Check that "Show on page" from another tab still finds a
  listener in tabs opened before the reader was used there.

### R5. The ingest worker loads pdf.js for every job (P2, S to M)

- **Area:** worker, bundle size.
- **Where:** `src/ingestion/ingest.worker.ts:1-9` (static pdf.js imports),
  `src/ingestion/client-ingest.ts:165, 171, 203` (`ASSEMBLE_RAW` for HTML, EPUB and paste),
  `scripts/build.mjs:163-170` (`splitting: false` for the web worker).
- **What is wrong:** pasting text or opening an HTML file starts a worker that must load 1.32 MB
  (extension) or 1.76 MB (web) of pdf.js before it can tokenize. The raw blocks are cloned in and
  the whole document cloned out (about 6 MB for 12,000 words).
- **Proposed change:** import `pdf-ingestor` and `pdf.worker.mjs` dynamically inside the
  `INGEST_PDF` case. The extension worker is already in the splitting build; for the web, set
  `splitting: true` on the worker build (its chunks reach `precache.json` through the metafile
  loop at `build.mjs:192-202`).
- **Benefit (estimated from the bundle composition):** the worker's own code drops to roughly
  60 to 80 KB for non-PDF jobs. Time saved per first job was not measured.
- **Risk:** dynamic `import()` in module workers needs checking on Safari and Firefox (the plan
  already lists module workers as a check). `getWorker` falls back to the main thread on failure.
- **Related:** after R2, assembling 12,000 words takes 85 ms. Consider assembling on the main
  thread below a size threshold and keeping the worker for PDF and very long texts.

### R6. The popup loads Defuddle and Readability to show a list (P2, S)

- **Area:** extension startup.
- **Where:** `src/entrypoints/popup.tsx:10` (static import of `client-ingest`, which imports
  `html-ingestor` and `epub-ingestor` at `client-ingest.ts:7-8`).
- **What is wrong:** the popup opens on every toolbar click and loads 264 KB eagerly, 180 KB of it
  the extraction chunk that is only needed after a paste or a dropped file.
- **Proposed change:** `await import('../ingestion/client-ingest')` inside the paste and file
  handlers. Same for `sidepanel.tsx:12` and `reader.tsx:12`.
- **Benefit (measured from the metafile):** popup eager load 264 KB to about 84 KB.
- **Risk:** low; the first paste waits for one chunk from disk.

### R7. The timing prefix array is rebuilt on any settings change (P2, S)

- **Area:** signals.
- **Where:** `src/engine/reader-engine.ts:269-277` (`prefixMs` reads `this.settings.value`),
  `src/engine/timing.ts:36-194`.
- **What is wrong:** `prefixMs` depends on the whole settings object, so a text size key, a theme
  change, `lastPacedMode` or a width drag recomputes the delay of every token. It also rebuilds
  on each WPM step and each step of the speed ramp.
- **Proposed change:** (a) derive a `computed` of only the fields `getTokenDelayMs` reads, compared
  by a joined key, and build `prefixMs` from that. (b) Optional: the delay is
  `base × A + B` with `base = 60000 / wpm`, so two prefix arrays for A and B make speed changes
  free.
- **Benefit (measured):** 7 ms per avoided rebuild at 13,500 tokens, 24 ms at 111,000. The text
  size step measured 17.7 ms at 13,500 tokens; part of that is this rebuild, the rest is the reflow.
- **Risk:** (a) low, a missed field shows as a stale time left; `tests/timing.test.ts` is thorough.
  (b) needs care with the float sums; `Float32Array` loses precision past a few hours of text,
  which is already true today.

### R8. Stored documents are about twice as large as they need to be (P2, M)

- **Area:** memory, storage.
- **Where:** `src/ingestion/assemble.ts:358-359, 381-382` (`chunks2`, `chunks3`),
  `src/shared/types.ts` (`Token`), `tokenizer.ts:456`, `assemble.ts:268`.
- **What is wrong:** `chunks2` and `chunks3` are 30 % of a stored document and can be derived from
  the tokens; they are only read when `chunkSize` is 2 or 3. Each token carries three arrays
  (`parenContext`, `cueContext`, `cueClose`) that are empty for most words, and several `null`
  fields.
- **Proposed change:** build the chunk pools lazily in the engine (a `computed` keyed on the
  document and `chunkSize`) and stop storing them. Share one frozen empty array for the three
  context fields in memory. Leave the token shape alone otherwise.
- **Benefit (measured):** 6.15 MB to about 4.3 MB per 12,000-word document; less to clone to and
  from the worker and to and from the background worker for the overlay.
- **Risk:** documents saved earlier still have the fields (harmless). `buildPhraseChunks` then runs
  at load when chunking is on (32 ms in the profile for 30,000 tokens across four runs, so small).
  Code that writes to a token's context arrays must not exist; a frozen array makes that fail
  loudly.

### R9. Search matches are painted by two pieces of code (P2, S)

- **Area:** duplication.
- **Where:** `src/ui/ProseStage.tsx:1370-1395` and `src/ui/search/paint.ts:41-67` (called from
  `SearchPanel.tsx:189-196`).
- **What is wrong:** both set the `nova-search-hit` and `nova-search-active` highlights, with
  different caps (600 and 1,500 ranges), different handling of hidden hits and different
  priorities. Whichever effect runs last wins.
- **Proposed change:** keep `paint.ts` (it uses the stage handle and skips hidden hits) and delete
  the effect in `ProseStage`; have `SearchPanel` repaint when the stage's DOM version changes, which
  is the one thing the stage's copy does better.
- **Benefit:** one behaviour, about 25 lines less in `ProseStage`.
- **Risk:** the repaint after a section expands must still happen; `tests/search.test.ts` and
  `hover-cards.test.tsx` cover search.

### R10. `ProseStage.tsx` is 2,729 lines with four separable parts (P2, L)

- **Area:** structure.
- **Where:** `src/ui/ProseStage.tsx`.
- **What is wrong:** one file holds (a) pure DOM building, lines 231-735; (b) overlay painting,
  lines 910-1039; (c) Reader line and scroll navigation, lines 1494-1735; (d) selection and caret
  helpers, lines 75-229; plus the component. The component function alone is 1,690 lines.
- **Proposed change, in this order, each a move with no behaviour change:**
  1. `ui/prose/build-block.ts`: `renderTokenBlockDom`, citation runs, wrappers, bionic split.
  2. `ui/prose/overlays.ts`: `paintWordPills`, `paintLineFocus`, `buildRangeFromTokens`.
  3. `ui/prose/dom-select.ts`: `getSelectionRange`, `resolveCaretPoint`, `findBoundaryToken`
     (this also gathers 9 of the 31 `as unknown as` casts behind typed helpers).
  4. `ui/prose/BlockView.tsx`: the block switch at lines 2549-2701.
  5. Hooks for line navigation and for view requests.
- **Benefit:** the traps in `AGENTS.md` ("Rendering traps") each get a file to live in; the pure
  parts become testable without mounting the app.
- **Risk:** steps 1 to 4 are low risk. Step 5 touches the measure-during-render and layout-effect
  ordering that `AGENTS.md` warns about; do it last and verify in a browser.

### R11. `ProseStage` re-renders every block on every word (P3, M)

- **Area:** rendering.
- **Where:** `src/ui/ProseStage.tsx:1102` (reads `currentIndex` in render), `2549-2701` (maps every
  block), `790-857` (a new inline `ref` function per block per render), `1299-1309` (all user
  highlights rebuilt in the per-word effect).
- **What is wrong:** each word runs the component, creates a vnode per block and calls each
  block's ref twice. User highlight ranges are rebuilt although they did not change.
- **Proposed change:** only if a phone profile shows a need. Move the user-highlight block into
  its own effect keyed on `[userHighlights, domVersion]` (S, safe). Then wrap the block list in a
  memoised child that does not read `currentIndex`, and set `data-active-block` from an effect.
- **Benefit (measured):** the whole stage costs 0.4 to 0.6 ms a word on a desktop at 150 to 360
  blocks, so the gain is small there. Not measured on a phone.
- **Risk:** the spotlight CSS depends on `data-active-block`; the reflow anchor logic depends on
  render order.

### R12. `reader-engine.ts` repeats itself (P3, S to M)

- **Area:** structure.
- **Where:** `src/engine/reader-engine.ts`.
- **What is wrong and the change for each:**
  - Restarting playback at an index (TTS or scheduler) is written out five times: lines 667-672,
    754-767, 898-905, 946-956. One `private restartAt(index)`.
  - `paced === 'rsvp' || paced === 'split' ? paced : 'guided'` at 624 and 1166. One helper.
  - The index clamp `Math.max(0, Math.min(d.tokens.length - 1, …))` appears 17 times across `src`.
    One `clampIndex(doc, i)`.
  - `loadDocument` reads the session in both branches (543-562) with the same unread handling.
  - `findBlockById` falls back to a linear `find` (45-49); `doc.blocks.find((b) => b.id === …)`
    appears 10 more times across `src`, and `querySelector('[data-block-id="…"]')` 5 times in the
    stage. A `blockById` map per document (a `WeakMap` cache) serves all of them.
  - `finishRest(_how)` takes a parameter nobody reads (1311).
  - `countedWordPredicate` (1369-1379) allocates two closures and a filter object per word; cache
    it per filter change.
- **Benefit:** about 80 lines less and one place to change how playback restarts.
- **Risk:** low; `tests/engine-v3.test.ts` has 46 tests on this file.
- **Larger split, optional:** statistics and finishing (lines 1284-1423) and nudges (1311-1347,
  1606-1625) are self-contained and could be two small classes the engine owns.

### R13. Small formatting and theme helpers are copied between files (P3, S)

- **Area:** duplication.
- **Where:**
  - `formatDuration`: `TopHud.tsx:28` and `OutlineRail.tsx:47`, identical. Related:
    `formatShortDuration` (`TopHud.tsx:42`), `formatReadTime` (`ProseStage.tsx:865`),
    `formatMinutes` (`CompletionReward.tsx:21`), `formatLeft` (`web/app/library.ts:18`).
  - `getSystemPrefersDark` plus its `matchMedia` effect: `ReaderApp.tsx:58, 191-198`,
    `TopHud.tsx:53, 96-103`, `popup.tsx:29`, `options.tsx:26`. `TopHud` resolves the theme again
    although `ReaderApp` already did.
  - `dayKey`: `storage/stats-store.ts` and `ui/feedback/reading-stats.ts`.
  - `clamp`: `ReaderApp.tsx:65`, `celebrate.ts:51`.
- **Proposed change:** `src/shared/format-time.ts`, a `usePrefersDark()` hook, and pass
  `resolvedTheme` from `ReaderApp` to `TopHud` (it already passes `currentlyDark` to `ControlBar`).
- **Benefit:** one wording for durations everywhere.
- **Risk:** none beyond the moves.

### R14. Two modules read and validate the stored statistics (P3, S)

- **Area:** duplication, types.
- **Where:** `src/storage/stats-store.ts` (`StatsData`, `normalizeStats`, `loadStats`,
  `onStatsChanged`, a `StatsSummary`) and `src/ui/feedback/reading-stats.ts` (`StoredStats`,
  `sanitizeStats`, another `StatsSummary`).
- **What is wrong:** two type definitions and two sanitisers for one stored value, and two
  different types with the same name. `loadStats`, `onStatsChanged` and `emptyStats` in
  `stats-store.ts` are used only by tests.
- **Proposed change:** the view reads through `stats-store.ts` and derives its word counts from
  `StatsData`; delete the second sanitiser.
- **Risk:** `reading-stats.ts` also accepts an older shape (a bare number per month); check whether
  any install still has it before dropping that branch.

### R15. Unused and test-only exports (P3, S)

- **Area:** dead code.
- **Unused anywhere:** `ASIDE_KINDS` (`shared/asides.ts`), `Kbd` (`ui/settings/controls.tsx`),
  `clearCueCache` (`ui/rsvp/cues.ts`), `isKeyRecording` (`ui/settings/settings-ui-state.ts`),
  types `CompletionEffect` (`ui/feedback/celebrate.ts`) and `HighlightName` (`shared/constants.ts`).
- **Used only by tests:** `migrateV1Settings` (`shared/settings.ts:226`, an alias of
  `validateSettings`), `buildReferenceIndex` and `findReferenceBlocks` (`engine/references.ts`),
  `loadStats`, `onStatsChanged`, `emptyStats` (see R14).
- **Proposed change:** delete the first group; for the second, delete or drop the `export` where a
  test can go through the public function instead.
- **Note:** found with a text scan, not a type-aware tool; confirm each with a search before
  deleting.

### R16. The background worker bundles `marked` for a rare fallback (P3, S)

- **Area:** worker startup.
- **Where:** `src/entrypoints/background.ts:4, 254-269` (`handleSelectionFallback`).
- **What is wrong:** the worker loads 140 KB on each wake, 45 KB of it `marked`, to turn a
  selection's plain text into a document on restricted pages. The worker wakes on every right
  click (`NOVA_MENU_CONTEXT`, `content.ts:216-230`) and every statistics flush. Parsing a plain
  selection as Markdown can also turn `*`, `_` or a leading `#` in the text into formatting.
- **Proposed change:** build the `RawIngestResult` directly: split on blank lines into paragraph
  blocks with one plain inline each. That removes the import and the formatting surprise.
- **Benefit (measured from the metafile):** 140 KB to about 95 KB eager. Wake time not measured.
- **Risk:** a selection that really is Markdown loses its formatting on this fallback path.

### R17. The web start screen loads the whole reader and both extractors (P3, M)

- **Area:** web startup.
- **Where:** `src/entrypoints/web.tsx:3-15`, `src/web/app/WebApp.tsx`, `src/web/app/open-input.ts:6-8`.
- **What is wrong:** the entry is 511 KB (167 KB gzip). Defuddle and Readability (134 KB) and the
  reader UI load before the start screen shows, though they are needed only after a document is
  opened.
- **Proposed change:** dynamic imports for `open-input`'s ingestion and for `ReaderApp`; start
  them in the background once the start screen has painted so the first open does not wait.
- **Benefit (estimated):** the first paint needs roughly 150 KB less script. The service worker
  caches everything after the first visit, so this helps the first visit and phone parse time.
- **Risk:** offline first open must still work: the chunks are in `precache.json` automatically,
  but verify with `check:web` and an offline start.
- **Also here:** the web URL path extracts and assembles on the main thread
  (`open-input.ts:32-34`), while pasted text goes through the worker. After R2 the main-thread
  cost is acceptable; pick one path on purpose.

### R18. Live page capture serialises and re-parses the whole page (P3, M)

- **Area:** ingestion.
- **Where:** `src/ingestion/dom-capture.ts:416-426` (clone, then `outerHTML`),
  `src/ingestion/html-ingestor.ts:1084-1086` (parse), `1122` (clone for Defuddle), `1128` (parse
  Defuddle's HTML), `1143` (clone for Readability).
- **What is wrong:** a page goes through two or three full clones, two serialisations and two or
  three parses, all on the page's main thread in the content script.
- **Proposed change:** let `ingestHtml` accept an already-detached `Document`, so the live path
  skips `outerHTML` and the first parse. Run Readability only when Defuddle's result is short
  (already the case) and reuse one clone where the extractor does not mutate it.
- **Benefit:** not measured (see 2.5). Likely tens to low hundreds of ms on a long arXiv page.
- **Risk:** medium. The web path parses fetched HTML and the plan wants both paths to give the
  same output; a cloned live DOM is not identical to a parsed string (custom elements, form state,
  template contents). Needs the real-browser arXiv check `AGENTS.md` asks for.

### R19. Tests wait on the wall clock (P3, S)

- **Area:** tests.
- **Where:** `tests/integration-reader.test.tsx:478` (850 ms, waiting out
  `TOUCH_MOUSE_GHOST_MS`), `tests/hover-cards.test.tsx:177` (220 ms),
  `tests/engine-reading-position.test.ts:56, 62` (120 ms each, asserting whether playback advanced),
  `tests/media-zoom.test.tsx:73, 98`, `tests/phone-chrome.test.tsx:227, 239`.
- **What is wrong:** these pass or fail by real elapsed time. Commit `f051122` fixed one such
  flake already. `engine-reading-position.test.ts:48-66` compares two timed runs and is the most
  likely to fail on a loaded machine.
- **Proposed change:** `vi.useFakeTimers()` with `advanceTimersByTime` (6 test files already use
  it), or poll for the condition as `f051122` did. Put the repeated `flushUi` helper (copied into
  8 test files) in `tests/helpers.ts`.
- **Benefit (measured):** these waits are about 1.7 s of the 11.9 s run; the main gain is fewer
  flakes.
- **Risk:** the scheduler uses `performance.now()`; fake timers must mock it too.

### R20. Test gaps on code that can lose data (P2, S to M)

- **Area:** tests.
- **Where and what:**
  - `evictLruIfNeeded` (`idb-store.ts:80`): no test of what is evicted at the limit. Needed for R1.
  - Session save timing (`reader-engine.ts:1627`): no test that a position is saved during
    continuous playback. Needed for R3.
  - `scheduler.ts`: no direct test of drift compensation or `reschedule`.
  - `background.ts` launch paths and `popup.tsx`: no test imports the popup; the background is
    covered only through `context-menu.ts`.
- **Proposed change:** add the first two with R1 and R3. A scheduler test with fake timers is
  about 40 lines.

### R21. Build script: repeated options and no size guard (P3, S)

- **Area:** build.
- **Where:** `scripts/build.mjs`.
- **What is wrong and the change for each:**
  - The four `esbuild.build` calls repeat `bundle`, `minify`, `platform`, `jsx`,
    `jsxImportSource`, `external` (lines 67-82, 85-108, 148-160). One `base` object.
  - The font copy loop is written twice (50-56, 125-130).
  - `rmSync(distDir)` runs before the build (47), so a failed build leaves the owner's loaded
    extension without files. Build into a temporary folder and swap on success.
  - No metafile for the extension build and no size report. Add `--analyze` (write the metafiles,
    print the table in 2.2) and a budget in `scripts/check-web.mjs`, so a new eager dependency
    shows up in the build output.
  - The comment at line 213 says the worker is left out of the precache list; the list includes
    it (`precache.json` has `app/ingest.worker-*.js`) and only `sw.js` skips entries. Fix the
    comment.
- **Risk:** none for the first two; the folder swap must keep `dist/` as the path in `manifest.json`.

### R22. Tests and typecheck run only on a deploy (P2, S)

- **Area:** CI.
- **Where:** `.github/workflows/web.yml:9-12` (`on: push: branches: [main]`).
- **What is wrong:** work goes to `extension`; nothing runs there. The extension build is never
  built in CI.
- **Proposed change:** a second workflow on pushes to `extension`: install, `tsc`, `vitest`,
  both builds, `check:web`. No deploy step.
- **Risk:** none; about 1 to 2 minutes per push.

### R23. Editor backup files and stray notes are tracked (P3, S)

- **Area:** repository.
- **Where:** `AGENTS.md~`, `.AGENTS.md.un~` (editor backup and undo files), `emily-tasks.md`,
  `nova-reader-upgrade.md` (542 lines) at the repository root.
- **Proposed change:** remove the two backup files and add `*~` and `.*.un~` to `.gitignore`.
  Move the two notes under `docs/` or delete them; that is the owner's call (see U12).

### R24. Chunk-size logic is spread across the engine (P3, S)

- **Area:** structure.
- **Where:** `reader-engine.ts:374-393` (`activeChunk`), `782-797` (`stepWord`), `1488-1502`
  (`computeCurrentUnitDelay`), `timing.ts:183-184` (`buildPrefixMsArrays`).
- **What is wrong:** the pool choice (`chunkSize === 2 ? chunks2 : chunks3`) and the synergy
  factors 0.92 and 0.87 are written in three places each.
- **Proposed change:** one `chunkPool(doc, size)` and one `CHUNK_SYNERGY` table. Do it with R8,
  which changes where the pools come from.

## 4. Looked at and left alone

- **Per-word render cost and the Reader scroll handler:** measured, small (2.4). The linear scans
  in `tokenAtReadingLine` (`ProseStage.tsx:1855-1875`) and `adjacentLineToken` (`1532-1562`) could
  be binary searches, but at 0.2 to 0.5 ms a frame there is no need.
- **`noUncheckedIndexedAccess`:** 725 errors. The code clamps indexes by hand almost everywhere;
  turning this on would be churn for little safety.
- **CSS:** no unused classes found; the stylesheets are large (`shell.css` 2,206 lines) but used.
- **Settings model, key registry, platform seam:** single-source as `AGENTS.md` describes; the
  tests that enforce them pass.
- **Typography variables set on both the shell and the stage** (`ReaderApp.tsx:493-503`,
  `ProseStage.tsx:1177-1189`): a recorded decision, kept.
- **Service worker precaching all 20 fonts and the pdf.js worker (about 3.3 MB):** right for an
  offline reader.
- **Search index:** built once per document and cached; 11 ms to build and query at 13,500 tokens.

## 5. Suggested order

1. R1 + R3 + the two tests from R20 (one change, half a day).
2. R2 (an hour, with the shared grapheme helper).
3. R6, R7a, R9, R22 (small, independent).
4. R5, then R4 (the two bundle changes that need a browser check).
5. R10 steps 1 to 4, R12, R13, R14, R15 as a tidy-up round.
6. R8 with R24 when there is a reason to touch the document format.

## 6. Layout / UX declutter observations

Questions for the owner; nothing here is a recommendation to implement.

- **U1.** The current speed shows twice on desktop: in the top HUD centre (`TopHud.tsx:388-409`) and
  in the bottom bar's speed control. Is the HUD copy needed when the bar is visible?
- **U2.** The HUD centre shows words read (`1,234 / 12,000`), time left, and the progress line.
  Three views of the same progress; is the word count useful day to day?
- **U3.** The magnifier icon in the HUD opens the command palette (`TopHud.tsx:483-496`), while
  search in the text is Ctrl/⌘+F with its own panel. A magnifier usually means search; should the
  icon change, or should one entry point serve both?
- **U4.** Theme can be changed in five places: the HUD sun/moon button (with a right-click meaning
  "follow system"), the Aa panel, the palette, the settings sheet and the popup. Is the HUD button
  still wanted next to Aa?
- **U5.** "Hide citations" has a bar pill, a key, a palette entry, a row in the simple panel and a
  row on the web start screen. "Dim asides" has a bar pill, a key and a simple-panel row. Could the bar
  pills go, given the key and the palette?
- **U6.** The bar pill for words per step (`1w` / `2w` / `3w`, `ControlBar.tsx:270-279`) has no key
  and sits beside the citation and aside pills. Is chunking used often enough for a permanent pill?
- **U7.** The transport has five buttons besides play: previous paragraph, previous word, rewind
  sentence, next word, next paragraph. All have keys. Would paragraph back/forward plus play be
  enough on screen?
- **U8.** Read aloud has a bar pill, a key, a palette entry and three settings (on, voice, voice speed). If it is rarely used,
  the pill could live in the palette only.
- **U9.** The Pacing settings group has about 35 entries, among them four blink timings (fade out,
  hold, fade in, interval), four resume thresholds and four long-word values. Could the blink
  timings collapse into one "blink length", and the resume pairs into one "ease in after a pause"
  strength?
- **U10.** Two settings for long words overlap: "Long word extra time" (ms per letter) and "Long
  word slowdown" (percent per letter, with a limit). Is one of them enough?
- **U11.** There are five settings surfaces: the Aa panel, the all-settings sheet, the options page,
  the popup's simple panel and the start screen's quick settings. The simple panel and the Aa
  panel show nearly the same rows; could they be one component in both places?
- **U12.** `emily-tasks.md` and `nova-reader-upgrade.md` sit at the repository root. Are they still
  in use, or can they move to `docs/` or go?
- **U13.** The floating "Resume Auto-Scroll ↘" button (`ProseStage.tsx:2718-2726`) and the "Your
  line" button in the bar do related jobs (get me back to where reading is). Could auto-scroll
  resume use the same reserved slot in the bar instead of a floating button?
- **U14.** The selection button reads "★ Highlight Selection" (`ProseStage.tsx:2714`), and the same
  action is in the right-click menu. Is the floating button wanted, given principle 1 (calm, low
  chrome)?

## 7. Debate outcome (2026-12-19)

The cross-vendor `debate` tool could not run on this machine (Windows: `os.fchmod`; Codex signed
out), so the review was cross-examined by two independent agents with code access: an adversarial
verifier (re-checked every claim, re-measured R1/R2/R7) and a value-vs-risk critic. Both are Claude
models, so their agreement is weaker evidence than a cross-vendor panel.

**Changed by the debate**
- R1: no new IDB index (needs a `DB_VERSION` bump and `openDB` has no blocked/blocking handlers);
  `getAllKeys()` + sessions, `get()` only for keys without a session. Eviction also deletes
  highlights (they were orphaned).
- R2: the ASCII-only fast path misses real text (curly quotes, dashes, accents). Widen to the
  verified ranges (0x20–0x7E, 0xA0–0x2FF, 0x370–0x482, 0x48A–0x52F, 0x2010–0x2027, 0x2030–0x205E;
  0 pairs differ from `Intl.Segmenter`) with a `charCodeAt` loop.
- R3: flush the session in the engine's existing `visibilitychange` handler (covers every surface)
  plus a 3–5 s throttle during playback (battery).
- R7: (b) is required, not optional: a speed ramp changes `effectiveWpm` almost every word, so the
  prefix array was rebuilt per word. Delay is linear in the base delay; store per-token
  coefficients once (`Float64Array`).
- R9: just delete ProseStage's search painter; SearchPanel already repaints via a MutationObserver.
- R17 + fonts (missed): the web entry is 511 KB before first paint; lazy-load the reader and
  ingestion behind the start screen (prefetch on idle so `#doc=` cold opens don't waterfall), and
  replace `font-display: block` (invisible text up to 3 s on slow phones).
- New: the overlay round-trips the whole document through runtime messaging after saving it
  (`content.ts:259`, `:70`; `background.ts:133`) — next round.

**This round (3.6.0):** R1 (+ highlights), R3, R20 (eviction + session-save tests), R7a+b, R2,
R5, R6, R17 + font-display, R21 (build into a temp folder, then swap), R9, R15 (unused group only),
R22 (tests on `extension` pushes, deploy only from `main`), R23 (backup files only).

**Deferred:** R4 (own round, needs browser checks of every launch path), R8 + R24, R10 (only
pure moves when the code is touched anyway), R11–R14, R16 (behaviour change: owner's call), R18,
R19 (fix flakes as they appear), the overlay round-trip.
