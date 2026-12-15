# Nova Reader 2.0 — Implementation-Grade Clean-Slate Rewrite Specification

> **Authority & Review Status**: Reviewed and hardened via dual-Carbon architectural audit. Every type signature, Manifest V3 origin/CSP constraint, Shadow-DOM API nuance, bundler rule, and Work Package file boundary is frozen here so concurrent **Neon (Flash)** implementation agents can execute cleanly with zero cross-module conflicts.

---

## 1. Scope & Explicit Non-Goals

### 1.1 In-Scope Product Capabilities (All 22 Mandatory)
1. **Three Mounting Surfaces From One Shared UI Core**:
   - **In-Page Shadow-DOM Zen Overlay** (injected on the active webpage with full CSS/keyboard isolation, dimmed backdrop, `Esc` to close).
   - **Standalone Reader Tab / Popup Window** (`dist/reader.html?doc=<docId>`).
   - **Chrome Side Panel** (`dist/sidepanel.html` via `chrome.sidePanel`).
2. **Four Seamless Reading Modes**:
   - **Focus RSVP Mode**: Centered zero-reflow ORP presentation; pausing smoothly reveals Editorial Prose View at the active token (configurable via `showProseOnPause`).
   - **Guided Context Speed-Reader (Auto-Progress in Full Text)**: Editorial Prose View stays open *while playing*; the highlighted word/phrase auto-advances using Nova's full timing engine with calm "reading-band" scrolling.
   - **Split View (RSVP + Live Context Strip)**: Compact ORP focal stage docked above a synchronized 5-line scrolling prose strip.
   - **Manual Editorial Prose Reader**: Clean long-form article reader (`65ch` default measure, metadata header, figures, lists, blockquotes, callouts, tables, code); clicking/double-clicking any word places the active cursor there.
3. **Multi-Word / Natural Phrase Chunking (1–3 Words per Tick)**: Configurable `1-word`, `2-word`, or `3-word` natural phrase grouping with proportional timing and phrase-centered ORP.
4. **Adaptive Complexity Pacing (Information-Density Auto-Throttle)**: Pre-scored token lexical/clause complexity factor (`0.88..1.35`) that gently slows dense technical/numeric clauses (~15–20%) and cruises slightly brisker (~8–10%) through simple function-word transitions (toggleable + strength slider).
5. **Synchronized Web Speech / Local TTS ("Dual-Channel" Mode)**: Local `window.speechSynthesis` audio (`V` key / speaker button) synchronized word-by-word with visual RSVP and Guided Context highlighting via `onboundary` word events + interpolated timer fallback for voices without boundary events.
6. **Dynamic Prefix-Sum Exact Timers (`Float32Array`)**: `O(1)` exact remaining reading time (down to the millisecond) computed dynamically in `src/engine/timing.ts` for the full document, progress-bar hover scrub preview, and every heading section—accounting for punctuation pauses, fixed-ms heading/long-word delays, adaptive pacing strength, citation skipping, and active WPM.
7. **Left-Edge Vertical Heading Rail ("Minimap Dots")**: Thin horizontal ticks/dots along the left edge scaled by heading depth (`H1`–`H4`), live `O(1)` active-section indicator, hover/focus floating hierarchical outline card with exact per-section remaining time, and click-to-jump.
8. **Scrubbable Progress Bar with Heading Ticks & Hover Time Tooltip**: Continuous progress bar (`transform: scaleX()`), subtle `H1`/`H2` tick marks, hover tooltip (`Section Title • 42% • 3m 15s left`), and click/drag scrubbing.
9. **CSS Custom Highlight API (`CSS.highlights`) Dual-Layer Highlighting**: Semantic paragraph DOM (zero per-word `<span class="word">` bloat) with native `::highlight(nova-active-word)` + optional `::highlight(nova-active-sentence)` soft sentence wash + `::highlight(nova-user-highlights)` saved highlights.
10. **Active Paragraph "Spotlight" Dimming**: Optional dimming (`opacity: 0.52`) of non-active blocks in Guided Context mode.
11. **Bionic / Saccade Fixation Weighting Toggle**: Optional bolding of initial word stems (`~40%` of graphemes) in Editorial Prose and Guided Context modes.
12. **Interactive Footnote & Link Preview Cards on Hover**: Hovering/focusing footnote references (`[1]`, `#fn1`, `doc-noteref`) or links in Prose/Pause view displays an inline floating preview card without scrolling away.
13. **Smart Handling for Figures, Code Blocks, Tables & Math Equations**: Rich rendering in Prose View; configurable behavior during RSVP (`'pause-card'` default | `'brief-prose'` | `'skip'`) with pinch-to-zoom/pan image lightbox (auto-skipping broken `onerror` images), scrollable tables, formatted code cards, and clean TeX/MathML rendering.
14. **System-First, 1-Click Toggleable Dark / Light / Sepia / OLED Themes**: Tracks `prefers-color-scheme: dark` live by default; 1-click HUD toggle overrides Light ↔ Dark (right-click or Appearance popover selects *System Auto*, *Paper Light*, *Warm Sepia*, *Charcoal Dark*, *OLED Black*); live-synced across all open views.
15. **In-Reader Text Size & Typography Studio (`Aa` Popover + `[` / `]`) + Bundled Offline `.woff2` Fonts**: Context-aware `[` and `]` hotkeys and `Aa` popover controlling RSVP font size, Prose font size, font family (*Atkinson Hyperlegible*, *Literata*, *System Sans*, *JetBrains Mono*), line measure, and line height—100% offline with strict CSP (`font-src 'self'`).
16. **`Cmd/Ctrl + K` Command Palette**: Fuzzy-searchable modal to jump to headings, search full article text and jump to matching token, switch modes/themes, toggle citations (`C`), target speed ramp (`W`), bionic, spotlight, TTS (`V`), or export highlights.
17. **Quick Rewind / "Wait, What?" (`R` or Mouse Wheel Up in RSVP)**: Hops back 1 sentence (or ~12 words in very long sentences) and resumes with a smooth post-jump ramp.
18. **Auto-Pause on Window Blur / Tab Switch**: Immediately pauses playback on `document.visibilitychange` (hidden) or `window.blur` (configurable, enabled by default).
19. **Global Keyboard Shortcut & Smart Launch (`Alt+R`)**: Reads highlighted selection if non-empty on active tab; otherwise extracts and opens the main article in the user's preferred surface (dynamically injecting `dist/content.js` via `chrome.scripting.executeScript` if the tab was opened prior to extension reload).
20. **Automatic Position Memory & Multi-Tab Session Isolation**: Deterministic `docId` URL routing (`?doc=<docId>`) backed by extension-origin IndexedDB (LRU cap of 30 recent sessions) so multiple open reader tabs never overwrite each other and reopening a URL restores/offers resume at exact `tokenIndex`.
21. **Inline Highlights, Bookmarks & Markdown Export**: Press `B` (bookmark/highlight active sentence) or select prose text -> *Highlight*; inspect/delete highlights in a lightweight popover and copy/download clean Obsidian-ready Markdown grouped under section headings.
22. **Upgraded Ingestion Pipeline (`Defuddle` + `@mozilla/readability` + Rich Selection/Clipboard + Off-Thread PDF/EPUB/Markdown)**:
    - Pre-normalizes lazy images (`data-src`, `srcset`, `<picture>`, `<noscript>`), deduplicates KaTeX/MathJax dual DOM (`<annotation encoding="application/x-tex">`), preserves code languages, tables, callouts, and footnote targets.
    - Extracts live DOM `Selection` HTML ranges on context-menu / `Alt+R` and `text/html` on clipboard paste.
    - Supports `.pdf` (`pdfjs-dist` in Worker with running header/footer stripping, page-number removal, and line-break de-hyphenation), `.epub` (`fflate` ZIP + POSIX-normalized OPF spine + XHTML AST), `.md`, `.html`, and `.txt`.
    - Preserves and unit-tests v1's domain intelligence: academic citation skipping (`C`) + punctuation inheritance, dynamic pause-duration ramp-up, logistic S-curve target WPM ramp (`W`), paired-dash & paren depth cues, and grapheme-safe (`Intl.Segmenter`) + number/unit-bound tokenization (`$4.2B`, `150\u00A0ms`).

### 1.2 Explicit Non-Goals (DO NOT BUILD)
- **NO Built-in "Read Later" Queue & Saved Library UI**: Do *not* build a saved-articles library page, folder/tag organizer, or "Save for Later" queue. Persistence is strictly for **multi-tab session isolation, active highlights export, and automatic resume of the 30 most recent sessions**.
- **NO Per-Domain or Per-Genre Auto-Profiles**: Do *not* build automatic per-domain WPM/mode profile rules.

---

## 2. Stack, Bundler & Critical MV3 / Chromium Rules

### 2.1 Deterministic Stack & Two-Pass `esbuild` Pipeline (`scripts/build.mjs`)
- **Dependencies**: `preact`, `@preact/signals`, `defuddle`, `@mozilla/readability`, `marked`, `fflate`, `pdfjs-dist`, `idb`, `@fontsource/atkinson-hyperlegible`, `@fontsource/literata`, `@fontsource/jetbrains-mono`.
- **Dev Dependencies**: `typescript`, `esbuild`, `vitest`, `jsdom`, `@types/chrome`.
- **Two Separate `esbuild.build()` Invocations** (both `platform: 'browser'`, `target: 'chrome128'`, `jsx: 'automatic'`, `jsxImportSource: 'preact'`, `external: ['canvas']`):
  1. **Build A — Content Script (`src/entrypoints/content.ts` -> `dist/content.js`)**:
     - `format: 'iife'`, `bundle: true`, `splitting: false`, `loader: { '.css': 'text' }`.
     - **Bundle Size Invariant**: `content.ts` MUST ONLY import `dom-capture.ts`, `html-ingestor.ts`, `assemble.ts`, `storage-client.ts`, `settings-store.ts`, `reader-engine.ts`, and `ReaderApp.tsx` (inlining `tokens.css`, `stages.css`, `shell.css` as strings for `ShadowRoot`). It **MUST NEVER** import `pdf-ingestor.ts`, `epub-ingestor.ts`, or `markdown-ingestor.ts`, keeping `dist/content.js` fast and small (`< 180 KB`).
  2. **Build B — Extension Pages, Background SW & Worker (`dist/`)**:
     - Entrypoints: `src/entrypoints/background.ts`, `src/entrypoints/reader.tsx`, `src/entrypoints/sidepanel.tsx`, `src/entrypoints/popup.tsx`, `src/ingestion/ingest.worker.ts`.
     - `format: 'esm'`, `bundle: true`, `splitting: true`, `outdir: 'dist'`, `loader: { '.css': 'css' }`.
- **Exact Copied Font Assets (`dist/fonts/`)**:
  Copy ONLY these 10 Latin `.woff2` files from `node_modules/@fontsource/*/files/` into `dist/fonts/`:
  - `atkinson-hyperlegible-latin-400-normal.woff2`, `atkinson-hyperlegible-latin-400-italic.woff2`, `atkinson-hyperlegible-latin-700-normal.woff2`, `atkinson-hyperlegible-latin-700-italic.woff2`
  - `literata-latin-400-normal.woff2`, `literata-latin-400-italic.woff2`, `literata-latin-600-normal.woff2`, `literata-latin-700-normal.woff2`
  - `jetbrains-mono-latin-400-normal.woff2`, `jetbrains-mono-latin-600-normal.woff2`

### 2.2 Mandatory Manifest V3 Schema (`manifest.json` at Repo Root)

```json
{
  "manifest_version": 3,
  "name": "Nova Reader",
  "version": "2.0.0",
  "description": "High-craft RSVP, Guided Context, and Editorial Reader with ORP alignment, adaptive pacing, and spatial outline navigation.",
  "permissions": ["activeTab", "storage", "clipboardRead", "scripting", "contextMenus", "sidePanel"],
  "background": {
    "service_worker": "dist/background.js",
    "type": "module"
  },
  "action": {
    "default_popup": "dist/popup.html",
    "default_icon": { "48": "icons/icon48.png", "128": "icons/icon128.png" }
  },
  "side_panel": {
    "default_path": "dist/sidepanel.html"
  },
  "icons": { "48": "icons/icon48.png", "128": "icons/icon128.png" },
  "commands": {
    "launch-nova-reader": {
      "suggested_key": { "default": "Alt+R", "mac": "Alt+R" },
      "description": "Read selection or active page in Nova Reader"
    }
  },
  "content_scripts": [
    {
      "matches": ["<all_urls>"],
      "js": ["dist/content.js"],
      "run_at": "document_idle"
    }
  ],
  "web_accessible_resources": [
    {
      "resources": ["dist/fonts/*.woff2"],
      "matches": ["<all_urls>"]
    }
  ],
  "content_security_policy": {
    "extension_pages": "default-src 'self'; img-src 'self' https: http: data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self';"
  }
}
```

### 2.3 Seven Non-Negotiable Runtime Rules (Preventing Chromium / Worker / Shadow-DOM Crashes)

1. **`DOMParser` Placement Rule (`DOMParser` does NOT exist in Web Workers or MV3 Service Workers!)**:
   - `dom-capture.ts`, `html-ingestor.ts`, and `epub-ingestor.ts` use native Blink `DOMParser` and therefore **only execute on surfaces with a DOM** (`content.ts`, `popup.tsx`, `reader.tsx`, `sidepanel.tsx`, or `vitest` `jsdom`), producing a plain-JSON `RawIngestResult`.
   - `ingest.worker.ts` (Web Worker) and `background.ts` (Service Worker) **NEVER touch `DOMParser` or `document`**: they only run 100% pure-JS modules (`markdown-ingestor.ts`, `pdf-ingestor.ts`, `tokenizer.ts`, `citations.ts`, `complexity.ts`, `assemble.ts`).
   - In `content.ts` (where host-page CSP blocks Workers), `content.ts` runs `capturePageOrSelection()` -> `ingestHtml()` -> `assembleDocument()` directly in the content script's Isolated World (~10 ms) and persists via `storageClient.saveDocument(doc)`.
2. **`pdfjs-dist` Direct Worker-Thread Registration (`chrome.runtime` does NOT exist in Dedicated Workers!)**:
   - Inside `ingest.worker.ts` AND `tests/setup.ts`, **never** call `chrome.runtime.getURL`. Instead, wire PDF.js directly to run on the worker thread without spawning a nested sub-worker:
     ```ts
     import * as pdfjsLib from 'pdfjs-dist/build/pdf.mjs';
     import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
     (globalThis as any).pdfjsWorker = { WorkerMessageHandler };
     ```
   - `tests/setup.ts` MUST also define a minimal `globalThis.DOMMatrix` polyfill class so `pdfjs-dist` loads cleanly inside `jsdom`.
3. **Cross-Origin IndexedDB Rule**:
   - `content.ts` runs on the webpage's `https://` origin—**never** call `window.indexedDB` directly from `content.ts`.
   - `src/storage/storage-client.ts` checks `const IS_EXT_ORIGIN = typeof location !== 'undefined' && location.protocol === 'chrome-extension:';`: calls `idb-store.ts` directly on extension pages, and proxies via `chrome.runtime.sendMessage({ type: 'NOVA_DB_RPC', ... })` to `background.ts` when inside `content.ts`.
   - Never put `Float32Array` or `Int32Array` inside JSON `sendMessage` payloads.
4. **`chrome.sidePanel.open()` Synchronous User-Gesture Rule**:
   - In Chromium MV3, `chrome.sidePanel.open({ windowId })` fails if called after any `await`! Whenever launching into `'sidepanel'`, call `chrome.sidePanel.open({ windowId })` **synchronously in the click/command/contextMenu handler before awaiting extraction**, write `{ status: 'loading' }` to `chrome.storage.local.set({ novaSidePanelState })`, and update `{ status: 'ready', docId }` once ingestion completes so `sidepanel.tsx` transitions smoothly.
5. **`chrome.storage.sync` Rate-Limit Rule**:
   - `settings-store.ts` updates in-memory `@preact/signals` immediately and **debounces `chrome.storage.sync.set()` by `500ms`**.
   - Target Speed Ramp (`targetWpm`) updates a transient `engine.effectiveWpm` signal during playback—it **never** writes `settings.wpm` to `chrome.storage.sync` on word ticks!
6. **Shadow-DOM Encapsulation Rules (`caretPositionFromPoint`, `getComposedRanges`, `@font-face`, `CSS.highlights`)**:
   - **Fonts**: Extension HTML pages load `dist/fonts.css` (`url('./fonts/...')`). `content.ts` injects `<style id="nova-reader-fontfaces">` into host `document.head` using `chrome.runtime.getURL('dist/fonts/...')`, while injecting `tokens.css + stages.css + shell.css` inside `shadowRoot`.
   - **Click-to-Jump**: Inside `ShadowRoot`, `document.caretPositionFromPoint(x, y)` retargets to the host element unless `{ shadowRoots: [rootNode] }` is passed:
     ```ts
     const pos = rootNode instanceof ShadowRoot
       ? (document as any).caretPositionFromPoint?.(x, y, { shadowRoots: [rootNode] })
       : document.caretPositionFromPoint?.(x, y);
     ```
     (with fallback to `(rootNode as any).caretRangeFromPoint?.(x, y)` / `document.caretRangeFromPoint?.(x, y)`).
   - **Selection-to-Highlight**: When `rootNode instanceof ShadowRoot`, read user drag-selection via `(sel as any).getComposedRanges?.({ shadowRoots: [rootNode] })?.[0]` (fallback `sel.rangeCount ? sel.getRangeAt(0) : null`).
   - **`::highlight()` Valid Properties & Cleanup**: `::highlight(nova-active-word)`, `::highlight(nova-active-sentence)`, and `::highlight(nova-user-highlights)` ONLY support `background-color`, `color`, `text-decoration`, and `text-shadow` (do NOT use `padding`, `margin`, or `border-radius`!). When closing the In-Page Overlay, delete all three keys from `CSS.highlights` and detach capture `keydown`/`blur` listeners.
7. **Zero-Reflow RSVP Grid & Whitespace Rule (`RsvpStage.tsx`)**:
   - Use **`grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);`** (NOT `1fr auto 1fr`, which shifts off-center when long words exceed half of a narrow Side Panel!) and **`white-space: pre;`** on `#word-before`, `#word-orp`, and `#word-after` so spaces inside 2–3 word phrase chunks never collapse.

---

## 3. Repository Layout & Zero-Collision Work Package Ownership

```text
nova-reader-extension/
├── manifest.json                      # [WP-1]
├── package.json                       # [WP-1]
├── tsconfig.json                      # [WP-1]
├── vitest.config.ts                   # [WP-1]
├── scripts/build.mjs                  # [WP-1]
├── tests/setup.ts                     # [WP-1] (DOMMatrix shim + pdfjsWorker direct handler)
├── icons/                             # Existing icon48.png, icon128.png
├── src/
│   ├── shared/                        # [WP-1 — Frozen Contracts, Zero Dependencies]
│   │   ├── types.ts                   # All AST, RawBlock, Engine, StageProps, RPC & Worker union types
│   │   ├── settings.ts                # NovaSettings, DEFAULT_SETTINGS, migrateV1Settings()
│   │   ├── constants.ts               # Common function words, abbreviations, non-author words, units
│   │   └── hash.ts                    # Deterministic docId & URL canonicalizer
│   ├── ingestion/
│   │   ├── dom-capture.ts             # [WP-2A] Live DOM/Selection cloner, lazy-img, KaTeX, footnotes
│   │   ├── html-ingestor.ts           # [WP-2A] Defuddle -> Readability -> DOM walker -> RawIngestResult
│   │   ├── epub-ingestor.ts           # [WP-2A] fflate ZIP + POSIX path OPF/XHTML -> RawIngestResult
│   │   ├── markdown-ingestor.ts       # [WP-2B] Pure-JS marked lexer -> RawIngestResult
│   │   ├── pdf-ingestor.ts            # [WP-2B] Pure-JS pdfjs-dist header/footer/hyphen cleaner -> RawIngestResult
│   │   ├── tokenizer.ts               # [WP-2B] Intl.Segmenter graphemes, ORP, number+unit binding, URLs, parens
│   │   ├── citations.ts               # [WP-2B] Academic citation span detector & punctuation inheritance
│   │   ├── complexity.ts              # [WP-2B] Adaptive complexityFactor scorer + 2/3-word PhraseChunk builder
│   │   ├── assemble.ts                # [WP-2B] Pure orchestrator: RawIngestResult -> NovaDocument
│   │   └── ingest.worker.ts           # [WP-4]  Worker router wiring pdf/markdown/assemble
│   ├── storage/                       # [WP-2C]
│   │   ├── idb-store.ts               # Extension-origin IndexedDB (30-doc LRU eviction)
│   │   ├── storage-client.ts          # Isomorphic IDB / background RPC client
│   │   └── settings-store.ts          # Debounced chrome.storage.sync + live @preact/signals bus
│   ├── engine/                        # [WP-2C]
│   │   ├── timing.ts                  # Pure getTokenDelayMs() + dynamic Float32Array buildPrefixMsArrays()
│   │   ├── scheduler.ts               # Drift-compensated performance.now() loop + blur/visibility pause
│   │   ├── tts-controller.ts          # Synchronized speechSynthesis + word-boundary & fallback timer
│   │   ├── markdown-export.ts         # Obsidian-ready Markdown highlight exporter grouped by heading
│   │   └── reader-engine.ts           # Central IReaderEngine implementation (@preact/signals)
│   ├── ui/
│   │   ├── styles/
│   │   │   ├── fonts.css              # [WP-1]  @font-face declarations for extension HTML pages
│   │   │   ├── tokens.css             # [WP-1]  Frozen CSS custom properties for Light/Sepia/Dark/OLED
│   │   │   ├── stages.css             # [WP-3A] Styles for RsvpStage, ProseStage, SplitStage, Media, Previews
│   │   │   └── shell.css              # [WP-3B] Styles for AppShell, TopHud, OutlineRail, ControlBar, Popovers
│   │   ├── RsvpStage.tsx              # [WP-3A]
│   │   ├── ProseStage.tsx             # [WP-3A]
│   │   ├── SplitStage.tsx             # [WP-3A]
│   │   ├── PreviewCard.tsx            # [WP-3A]
│   │   ├── MediaInspector.tsx         # [WP-3A]
│   │   ├── TopHud.tsx                 # [WP-3B]
│   │   ├── OutlineRail.tsx            # [WP-3B]
│   │   ├── ControlBar.tsx             # [WP-3B]
│   │   ├── TypographyPopover.tsx      # [WP-3B]
│   │   ├── HighlightsPopover.tsx      # [WP-3B]
│   │   ├── CommandPalette.tsx         # [WP-3B]
│   │   ├── FileDropZone.tsx           # [WP-3B]
│   │   └── ReaderApp.tsx              # [WP-4]  Assembles 3-zone shell + stages + keyboard capture + dropzone
│   └── entrypoints/                   # [WP-4]
│       ├── background.ts
│       ├── content.ts
│       ├── reader.html / reader.tsx
│       ├── sidepanel.html / sidepanel.tsx
│       └── popup.html / popup.tsx
```

---

## 4. Frozen TypeScript Contracts (`src/shared/types.ts` & `settings.ts`)

### 4.1 `src/shared/types.ts` (Complete Verbatim Contract)

```ts
import type { ReadonlySignal, Signal } from '@preact/signals';
import type { NovaSettings } from './settings';

// Use `as const` object (NEVER `const enum`, which breaks esbuild isolatedModules)
export const TokenFlag = {
  None:             0,
  Bold:             1 << 0,
  Italic:           1 << 1,
  Code:             1 << 2,
  Strike:           1 << 3,
  Sup:              1 << 4,
  Sub:              1 << 5,
  Citation:         1 << 6,
  PairedDash:       1 << 7,
  SentenceEnd:      1 << 8,
  ClauseEnd:        1 << 9,
  BlockEnd:         1 << 10,
  HeadingWord:      1 << 11,
  InspectableMedia: 1 << 12,
} as const;
export type TokenFlagMask = number;

export type ReaderMode = 'rsvp' | 'guided' | 'split' | 'prose';
export type ReaderSurface = 'overlay' | 'window' | 'tab' | 'sidepanel';
export type ThemeChoice = 'system' | 'light' | 'sepia' | 'dark' | 'oled';
export type ResolvedTheme = 'light' | 'sepia' | 'dark' | 'oled';
export type MediaPolicy = 'pause-card' | 'brief-prose' | 'skip';
export type SourceType = 'webpage' | 'selection' | 'paste' | 'pdf' | 'epub' | 'markdown';

export interface InlineSpan {
  text: string;
  flags: TokenFlagMask;       // Bold | Italic | Code | Strike | Sup | Sub
  linkUrl?: string;
  footnoteId?: string;
}

export interface FootnoteDef {
  id: string;
  label: string;
  text: string;
}

/** Pre-tokenization block emitted by WP-2A (HTML/EPUB) and WP-2B (Markdown/PDF) ingestors */
export type RawBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineSpan[] }
  | { type: 'paragraph' | 'blockquote' | 'callout'; calloutKind?: string; inlines: InlineSpan[] }
  | { type: 'list-item'; ordered: boolean; index: number; depth: number; inlines: InlineSpan[] }
  | { type: 'figure'; src: string; alt: string; captionText?: string }
  | { type: 'code-block'; language: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'math-block'; tex: string }
  | { type: 'hr' };

export interface RawIngestResult {
  meta: {
    sourceType: SourceType;
    url?: string;
    title: string;
    author?: string;
    siteName?: string;
  };
  blocks: RawBlock[];
  footnotes: Record<string, FootnoteDef>;
}

/** Post-assembly block stored in NovaDocument */
export type Block =
  | { id: number; type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'paragraph' | 'blockquote' | 'callout'; calloutKind?: string; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'list-item'; ordered: boolean; index: number; depth: number; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'figure'; src: string; alt: string; captionText?: string; tokenIndex: number }
  | { id: number; type: 'code-block'; language: string; code: string; tokenIndex: number }
  | { id: number; type: 'table'; headers: string[]; rows: string[][]; tokenIndex: number }
  | { id: number; type: 'math-block'; tex: string; tokenIndex: number }
  | { id: number; type: 'hr'; startToken: number; endToken: number };

export interface HeadingNode {
  headingIndex: number;
  blockId: number;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
  startToken: number;
  endToken: number;           // exclusive: runs until next heading or tokens.length
}

export interface Token {
  index: number;
  blockId: number;
  sentenceId: number;
  headingIndex: number;       // -1 before first heading, else index into headings[]
  raw: string;
  display: string;
  strippedDisplay: string | null;
  orpOffset: number;          // UTF-16 offset in `display`
  orpLength: number;          // UTF-16 code-unit length of ORP grapheme
  strippedOrpOffset?: number;
  strippedOrpLength?: number;
  continuation: '-' | '/' | null;
  linkUrl: string | null;
  footnoteId: string | null;
  parenContext: string[];     // open delimiters BEFORE this token
  parenDepth: number;         // open depth DURING this token
  complexityFactor: number;   // 0.88 .. 1.35 (1.0 = neutral)
  flags: TokenFlagMask;
}

export interface PhraseChunk {
  chunkIndex: number;
  startToken: number;
  endToken: number;           // exclusive (1..3 tokens)
  text: string;
  orpOffset: number;
  orpLength: number;
}

export interface NovaDocument {
  id: string;
  meta: {
    sourceType: SourceType;
    url?: string;
    title: string;
    author?: string;
    siteName?: string;
    createdAt: number;
  };
  blocks: Block[];
  headings: HeadingNode[];
  footnotes: Record<string, FootnoteDef>;
  tokens: Token[];
  sentenceStarts: number[];   // sentenceId -> first token index
  chunks2: PhraseChunk[];
  chunks3: PhraseChunk[];
}

export interface ReadingSession {
  docId: string;
  url?: string;
  title: string;
  tokenIndex: number;
  totalTokens: number;
  mode: ReaderMode;
  updatedAt: number;
}

export interface ArticleHighlight {
  id: string;
  docId: string;
  startToken: number;
  endToken: number;           // inclusive
  text: string;
  headingTitle?: string;
  note?: string;
  createdAt: number;
}

/** Shared Reactive Engine Interface consumed by all WP-3A & WP-3B UI components */
export interface IReaderEngine {
  readonly doc: ReadonlySignal<NovaDocument | null>;
  readonly settings: ReadonlySignal<NovaSettings>;
  readonly playing: ReadonlySignal<boolean>;
  readonly mode: ReadonlySignal<ReaderMode>;
  readonly currentIndex: ReadonlySignal<number>;
  readonly effectiveWpm: ReadonlySignal<number>;
  readonly targetRampActive: ReadonlySignal<boolean>;
  readonly activeChunk: ReadonlySignal<PhraseChunk | null>;
  readonly activeBlock: ReadonlySignal<Block | null>;
  readonly activeMediaBlock: Signal<Block | null>;
  readonly activeHeadingIndex: ReadonlySignal<number>;
  readonly highlights: ReadonlySignal<ArticleHighlight[]>;
  readonly remainingMs: ReadonlySignal<number>;
  readonly totalMs: ReadonlySignal<number>;
  readonly progressRatio: ReadonlySignal<number>;

  loadDocument(doc: NovaDocument, initialIndex?: number): Promise<void>;
  play(): void;
  pause(): void;
  togglePause(): void;
  setMode(mode: ReaderMode): void;
  seekToToken(index: number): void;
  stepWord(delta: -1 | 1): void;
  stepParagraph(delta: -1 | 1): void;
  rewindSentence(): void;
  adjustSpeed(deltaWpm: number): void;
  toggleTargetRamp(): void;
  toggleSkipCitations(): void;
  toggleTts(): void;
  getRangeDurationMs(startToken: number, endToken: number): number;
  bookmarkCurrentSentence(): Promise<ArticleHighlight | null>;
  addHighlightRange(startToken: number, endToken: number, note?: string): Promise<ArticleHighlight | null>;
  removeHighlight(id: string): Promise<void>;
  exportHighlightsMarkdown(): string;
  dismissMediaCard(advance?: boolean): void;
  dispose(): void;
}

export interface StageProps {
  engine: IReaderEngine;
  rootNode: Document | ShadowRoot;
  onShowPreview?: (info: { rect: DOMRect; title?: string; body: string; url?: string } | null) => void;
}

/** Worker & Runtime RPC Discriminated Unions */
export type IngestWorkerRequest =
  | { id: string; type: 'INGEST_MARKDOWN'; text: string; title?: string; sourceType?: SourceType; url?: string }
  | { id: string; type: 'INGEST_PDF'; buffer: ArrayBuffer; fileName: string }
  | { id: string; type: 'ASSEMBLE_RAW'; raw: RawIngestResult };

export type IngestWorkerResponse =
  | { id: string; ok: true; doc: NovaDocument }
  | { id: string; ok: false; error: string };

export type DbRpcCall =
  | { method: 'getDocument'; args: [docId: string] }
  | { method: 'saveDocument'; args: [doc: NovaDocument] }
  | { method: 'getSession'; args: [docId: string] }
  | { method: 'getSessionByUrl'; args: [url: string] }
  | { method: 'saveSession'; args: [session: ReadingSession] }
  | { method: 'getRecentSessions'; args: [limit?: number] }
  | { method: 'getHighlights'; args: [docId: string] }
  | { method: 'saveHighlight'; args: [highlight: ArticleHighlight] }
  | { method: 'deleteHighlight'; args: [id: string] };

export type RuntimeMessage =
  | { type: 'NOVA_EXTRACT_PAGE'; onlySelection?: boolean }
  | { type: 'NOVA_OPEN_OVERLAY'; docId: string }
  | { type: 'NOVA_DB_RPC'; call: DbRpcCall }
  | { type: 'NOVA_LAUNCH_DOC'; docId: string; surface: ReaderSurface };
```

### 4.2 Exact Module Function Signatures (Frozen Across Work Packages)

- `src/ingestion/dom-capture.ts` (`WP-2A`):
  `export function captureLiveDom(doc: Document, opts?: { onlySelection?: boolean }): { html: string; url: string; title: string; isSelection: boolean; footnotes: Record<string, FootnoteDef> } | null`
- `src/ingestion/html-ingestor.ts` (`WP-2A`):
  `export function ingestHtml(html: string, opts: { url?: string; title?: string; sourceType?: SourceType; preExtractedFootnotes?: Record<string, FootnoteDef> }): RawIngestResult`
- `src/ingestion/epub-ingestor.ts` (`WP-2A`):
  `export async function ingestEpub(buffer: ArrayBuffer, fileName: string): Promise<RawIngestResult>`
- `src/ingestion/markdown-ingestor.ts` (`WP-2B`):
  `export function ingestMarkdown(text: string, opts?: { title?: string; sourceType?: SourceType; url?: string }): RawIngestResult`
- `src/ingestion/pdf-ingestor.ts` (`WP-2B`):
  `export async function ingestPdf(buffer: ArrayBuffer, fileName: string): Promise<RawIngestResult>`
- `src/ingestion/assemble.ts` (`WP-2B`):
  `export function assembleDocument(raw: RawIngestResult): NovaDocument`

### 4.3 Settings Migration Rules (`src/shared/settings.ts`)

`migrateV1Settings(raw: Record<string, unknown>): NovaSettings` MUST translate legacy `chrome.storage.sync.rsvpSettings` fields cleanly:
- `raw.fontSize` (number) -> `rsvpFontSize` (clamped `24..110`).
- `raw.openInWindow` (boolean) -> if `raw.preferredSurface` absent: `raw.openInWindow === false ? 'tab' : 'window'`.
- `raw.darkMode` -> if `raw.theme` absent: `raw.darkMode === true || raw.darkMode === 'dark' ? 'dark' : raw.darkMode === false || raw.darkMode === 'light' ? 'light' : 'system'`.
- `raw.fontFamily` (string) -> `'literata'` if `/literata|georgia|serif/i` (and not `sans-serif`), `'mono'` if `/mono|consolas/i`, `'system'` if `/segoe|system-ui|inter/i`, else `'atkinson'`.
- `raw.orpColor` (string) -> only set `customOrpColor` if valid hex AND `raw.orpColor.toLowerCase() !== '#e63946'`.
- `raw.targetWpmRampMinutes` -> `Number.isFinite(Number(val)) && Number(val) >= 0.5 ? Number(val) : 5` (repairs v1 `NaN` corruption!).
- `raw.focusLineHeight` -> clamp `8..60` (default `18`).

### 4.4 Frozen CSS Custom Properties (`src/ui/styles/tokens.css`)

Both `WP-3A` (`stages.css`) and `WP-3B` (`shell.css`) MUST reference ONLY these CSS variables (applied on `[data-nova-theme="light" | "sepia" | "dark" | "oled"]` root container):
- Surfaces: `--nova-bg`, `--nova-bg-elevated`, `--nova-bg-subtle`, `--nova-bg-backdrop`, `--nova-border`
- Text: `--nova-text`, `--nova-text-muted`, `--nova-text-faint`
- Accents & Highlights: `--nova-orp`, `--nova-focus-line`, `--nova-hl-word-bg`, `--nova-hl-word-fg`, `--nova-hl-sentence-bg`, `--nova-hl-saved-bg`
- Dynamic Typography: `--nova-font-active`, `--nova-font-mono`, `--nova-rsvp-size`, `--nova-prose-size`, `--nova-prose-measure`, `--nova-prose-lh`, `--nova-focus-w`, `--nova-focus-h`

---

## 5. Key Subsystem Implementation Rules

1. **`Defuddle` + Readability Extraction (`html-ingestor.ts`)**:
   - Parse input `html` via `new DOMParser().parseFromString(html, 'text/html')`.
   - `new Defuddle(parsedDoc, { url }).parse()` returns `{ content: string, title, author, site }` where `content` is an **HTML string**—parse `result.content` via `DOMParser` into a clean DOM container before walking blocks!
   - If word count `< 40` (unless `sourceType === 'selection'`), fallback to `new Readability(parsedDoc.cloneNode(true) as Document).parse()`, then fallback to body/density container.
2. **EPUB POSIX Path Resolution (`epub-ingestor.ts`)**:
   - `.opf` files typically reside in `OEBPS/content.opf`. Resolve `<item href="...">` relative to the `.opf` directory, and chapter `<img src="../Images/x.png">` relative to the chapter `.xhtml` directory using POSIX `/` normalization (`resolveZipPath(baseDir, relHref)`) before looking up bytes in `fflate.unzipSync()`. Skip individual images `> 2 MB` (and cap total embedded base64 images per EPUB at `20 MB`), yielding `await new Promise(r => setTimeout(r, 0))` every 3 chapters.
3. **Dynamic Millisecond Prefix-Sum Timers (`src/engine/timing.ts`)**:
   - `getTokenDelayMs(doc, index, settings, effectiveWpm)` computes the exact ms delay for token `index` (inheriting punctuation/block-end from skipped trailing citations when `settings.skipCitations` is true, adding fixed `headingPauseMs` and `longWordExtraMs`, and scaling by `1 + (token.complexityFactor - 1) * settings.adaptivePacingStrength` when `settings.adaptivePacing` is true).
   - `buildPrefixMsArrays(doc, settings, effectiveWpm): Float32Array` builds `prefixMs` (`length = tokens.length + 1`, storing `0` for skipped citation tokens when `settings.skipCitations` is true and applying the `0.92` / `0.87` synergy factor for `chunkSize` 2 / 3). Recomputed via `computed()` signal in `< 0.3 ms` whenever `doc`, `effectiveWpm`, or timing settings change—guaranteeing 100% exact ETA parity!
4. **Media Policies & Broken Image Resilience (`reader-engine.ts` & `MediaInspector.tsx`)**:
   - Each `figure`, `code-block`, `table`, and `math-block` has 1 synthetic token (`TokenFlag.InspectableMedia | TokenFlag.BlockEnd`).
   - During `rsvp` or `split` playback, inspect the block's policy (`figurePolicy` / `codePolicy` / `tablePolicy`; `math-block` uses `codePolicy`):
     - `'pause-card'`: set `activeMediaBlock.value = block`, advance `currentIndex` past the token, and call `pause()`. (`Space` or closing the card resumes playback). If an `<img>` fires `onerror` in `MediaInspector`, auto-call `engine.dismissMediaCard(true)` so broken images never strand playback!
     - `'brief-prose'`: temporarily pause on the media token for `2.5 × paragraphDelay` without modal lock, or show inline in `ProseStage`.
     - `'skip'`: skip immediately during playback.
5. **Bionic-Safe Click-to-Jump (`ProseStage.tsx`)**:
   - While rendering block text nodes (including `<b class="nova-bionic">stem</b>` + `tail` pairs when `bionicMode` is ON), record every `Text` node in a `WeakMap<Text, Array<{ start: number; end: number; tokenIndex: number }>>` plus a `tokenDomAnchors` array (`{ startNode: Text; startOffset: number; endNode: Text; endOffset: number } | null`).
   - Click-to-Jump looks up `pos.offsetNode` directly in the `WeakMap` (`O(1)`!)—working identically whether Bionic mode is ON or OFF.

---

## 6. Staged Work Packages for Neon (Flash) Agents

### Stage 1 — Foundation, Build System, Contracts & Typed Stubs (`WP-1`)
- **Action**: Remove legacy v1 root `.js/.html/.css` files (preserved in Git commit `3f74e7f`). Create `package.json`, `tsconfig.json`, `vitest.config.ts`, `tests/setup.ts`, `scripts/build.mjs`, `manifest.json`, `.gitignore`, `src/shared/{types,settings,constants,hash}.ts`, `src/ui/styles/{fonts,tokens}.css`, and minimal typed stub files for Stage 2–4 modules so `npm run typecheck` succeeds immediately.
- **Gate**: `pnpm install` + `npm run typecheck` exits `0`.

### Stage 2 — Parallel Core Subsystems (`WP-2A || WP-2B || WP-2C`)
*(Zero shared files and zero cross-imports between `2A`, `2B`, and `2C`!)*
- **`WP-2A` (DOM Capture, HTML/Defuddle/Readability & EPUB Ingestors)**:
  - Owns: `src/ingestion/dom-capture.ts`, `src/ingestion/html-ingestor.ts`, `src/ingestion/epub-ingestor.ts`, `tests/html-epub-ingestor.test.ts`.
- **`WP-2B` (Markdown, PDF, Grapheme Tokenizer, Citations, Complexity, Phrases & Assembler)**:
  - Owns: `src/ingestion/markdown-ingestor.ts`, `src/ingestion/pdf-ingestor.ts`, `src/ingestion/tokenizer.ts`, `src/ingestion/citations.ts`, `src/ingestion/complexity.ts`, `src/ingestion/assemble.ts`, `tests/tokenizer.test.ts`, `tests/citations.test.ts`, `tests/complexity-phrases.test.ts`, `tests/pdf-markdown-ingestor.test.ts`.
- **`WP-2C` (IndexedDB/RPC Storage, Dynamic Prefix-Ms Timing, Drift-Free Scheduler, TTS, Markdown Export & `ReaderEngine`)**:
  - Owns: `src/storage/idb-store.ts`, `src/storage/storage-client.ts`, `src/storage/settings-store.ts`, `src/engine/timing.ts`, `src/engine/scheduler.ts`, `src/engine/tts-controller.ts`, `src/engine/markdown-export.ts`, `src/engine/reader-engine.ts`, `tests/timing.test.ts`, `tests/engine-highlights.test.ts`.
- **Gate**: `npm run typecheck` && `npm test` all green.

### Stage 3 — Parallel UI Components (`WP-3A || WP-3B`)
*(Zero shared CSS or TSX files!)*
- **`WP-3A` (Reading Stages, `CSS.highlights`, Footnote Previews & Media Inspector)**:
  - Owns: `src/ui/styles/stages.css`, `src/ui/RsvpStage.tsx`, `src/ui/ProseStage.tsx`, `src/ui/SplitStage.tsx`, `src/ui/PreviewCard.tsx`, `src/ui/MediaInspector.tsx`.
- **`WP-3B` (Top HUD, Left-Edge Minimap Dots Rail, Control Bar, Typography/Theme Studio, Highlights, Command Palette & File Dropzone)**:
  - Owns: `src/ui/styles/shell.css`, `src/ui/TopHud.tsx`, `src/ui/OutlineRail.tsx`, `src/ui/ControlBar.tsx`, `src/ui/TypographyPopover.tsx`, `src/ui/HighlightsPopover.tsx`, `src/ui/CommandPalette.tsx`, `src/ui/FileDropZone.tsx`.
- **Gate**: `npm run typecheck` exits `0`.

### Stage 4 — Shell Assembly, MV3 Surfaces, Worker & E2E Build Verification (`WP-4`)
- Owns: `src/ingestion/ingest.worker.ts`, `src/ui/ReaderApp.tsx`, `src/entrypoints/background.ts`, `src/entrypoints/content.ts`, `src/entrypoints/reader.html`, `src/entrypoints/reader.tsx`, `src/entrypoints/sidepanel.html`, `src/entrypoints/sidepanel.tsx`, `src/entrypoints/popup.html`, `src/entrypoints/popup.tsx`, `tests/integration-reader.test.tsx`.
- **Final Verification Gate**:
  1. `npm run typecheck` -> `0` errors.
  2. `npm test` -> `100%` passing suites across tokenizer, citations, complexity/phrases, HTML/EPUB/PDF/Markdown ingestion, dynamic prefix-ms timing, highlights Markdown export, and UI integration.
  3. `npm run build` -> emits complete `dist/` unpacked MV3 bundle (`dist/content.js < 250 KB`, all 10 `.woff2` fonts present in `dist/fonts/`, valid root `manifest.json`, zero remote URLs).
