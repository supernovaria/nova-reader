# Nova Reader — agent instructions

Nova Reader is a Chrome MV3 extension for reading articles and papers (mostly arXiv / research HTML)
with RSVP, Guided, Split and Reader modes. Preact + signals, esbuild, Vitest (jsdom). This file holds
the owner's preferences and the project traps learned while building v2 and v3; keep it current when a
round of work teaches something new.

## Repository layout

One codebase builds both the Chrome extension (`dist/`) and the web reader PWA (`dist-web/`), on
the **`extension` branch** of `github.com/supernovaria/nova-reader`. The old plain-JS web reader is
kept on `page-v1`. `main` is what GitHub Pages deploys (via `.github/workflows/web.yml`); work goes
to `extension`, and the owner publishes with `git push origin extension:main`. Never push to `main`
yourself. The own CORS proxy is a Cloudflare Worker in `proxy/` (owner deploys with wrangler); the
web build reads its URL from the `NOVA_PROXY_URL` repository variable; the proxy's
`ALLOWED_ORIGINS` must list every origin the reader is served from. The live web reader is
**https://reader.nova-projects.cc/** (GitHub Pages custom domain, CNAME in Cloudflare DNS-only;
`supernovaria.github.io/nova-reader/` redirects there). Continue-on-phone links use the build
constant `__NOVA_WEB_URL__` (env `NOVA_WEB_URL`).
See `docs/web-build-plan.md` for the design.

- **Platform seam:** shared code reaches storage, stats and the ingest worker only through
  `platform()` (`src/platform/`); `chrome.*` runtime/storage calls are allowed only in
  `src/platform/chrome.ts`, `src/storage` Chrome branches and extension-only entry points (a test
  enforces it). Extension-only settings carry `platforms: ['extension']`.
- **Web app:** `src/entrypoints/web.tsx`, `src/web/app` (start screen = owner's pick "D", library,
  `#doc=` routing; the gear opens the reader's Reading panel (`SimplePanel`, or All settings when
  "Always open these" is on), the quick row has speed, Hide citations and theme swatches, and
  Ctrl/⌘+K or the ⌘ button opens the start screen's own command list, `StartCommands.tsx`), `src/web/fetch` (direct fetch, then proxies only on network/CORS failure, never
  for private hosts), `src/web/share.ts`, `src/web/v1-import.ts`, `src/web/pwa` (service worker:
  only touches `nova-reader-web-*` and v1 caches, since the origin hosts other sites). Links and
  images go through `src/shared/safe-url.ts`; the web page has a strict CSP.
- **Web first load stays small:** the start screen must not import the reader, the extractors or
  pdf.js; they load from `src/web/app/lazy.ts` (prefetched on idle, started at boot when a doc is
  coming). `check:web` enforces a 200 KB start-screen budget and that every chunk is precached;
  `tests/lazy-chunks.test.ts` guards eager imports. pdf.js loads only on a PDF job.
- **Build output** goes to `.build/<target>` and is swapped into `dist/` / `dist-web/` only on
  success, so a broken build never wipes the loaded extension.
- **CI:** `.github/workflows/ci.yml` runs typecheck, tests and both builds on pushes to `extension`;
  `web.yml` deploys from `main` only. Third-party licences: `THIRD_PARTY_NOTICES.md` (update it when
  adding a dependency).

## Commands

```bash
pnpm exec tsc --noEmit     # typecheck (run after every edit batch)
pnpm exec vitest run       # all tests (keep them green; add tests for new behavior; .claude/ worktrees are excluded)
pnpm run build             # writes dist/ — the owner loads the unpacked extension from here
pnpm run build:web         # writes dist-web/ (web reader); then pnpm run check:web
```

After a build the owner reloads Nova Reader in `chrome://extensions`, refreshes pages that use the
in-page overlay, and re-opens documents (saved documents keep their old extraction).

## How to work with the owner

- **Bump the version every round** of shipped changes, in both `manifest.json` and `package.json`
  (minor for feature rounds, patch for small fixes). The popup reads it from the manifest. The owner
  uses it to tell builds apart. Minor changes or fixes are x.x.y changes, adding features or larger changes are x.y. changes and major upgrades or reworks are y. changes.
- **Verify in a real browser as well as jsdom.** Layout, scrolling, Defuddle extraction and CSS
  Highlights behave differently in jsdom. Use a throwaway harness in the scratchpad that bundles
  `src/` with esbuild and renders `ReaderApp` with an in-memory document (the extension pages need
  `chrome.*`). Measure with numbers (screen positions before/after, token indexes), then screenshot.
- **Report what was and wasn't verified**, including what only ran in the harness rather than the
  installed extension.
- Requests often arrive as a list mid-task; fold small corrections into the current work.
- When a request is ambiguous, pick the reading that best fits the stated intent, say which one you
  chose in a line, and make it easy to flip (e.g. key mappings, defaults behind a setting).
- Behavior the owner might want either way goes behind a setting with a sensible default rather than
  being forced (e.g. "Progress: main text only", citation marker style).
- **New UI: render options first.** Before building a new UI element, show a few variants side by
  side (a self-contained options page built from the real tokens/CSS, published as an artifact) and
  let the owner pick; skip this only when the right answer is clear.
- Number items continuously in messages to the owner (sub-numbers are fine) so they can refer to them.

## Design principles (the owner's taste)

1. **Calm, low-chrome reading.** UI fades while reading (top HUD, bottom bar, outline rail) and wakes
   only on deliberate movement (≥30 px travel) or near the screen edges. Prefer subtle: thin lines
   (progress bar 2 px), low opacity, faint ticks.
2. **Never disrupt the reader's place.** Any reflow (text size `-`/`=`, font, line height, width drag
   or presets) keeps the focused line or highlighted word at the same screen height. Buttons that
   appear/disappear must not shift other UI (reserved fixed-width slots, `visibility` not `display`).
   Jumps that only *look* somewhere (section/figure links) move the view, keep the reading position
   where it was, and offer "Go back".
3. **Outline for active UI states.** Red outline + slightly reddish text (`--nova-accent-text`) on a
   transparent background for buttons/chips, with no weight change. (In-text highlights like the
   sentence wash keep their soft fill.)
4. **The active word:** solid red, rounded pill with white text that *glides* between words, drawn as
   a mask (only glyphs under the red turn white). Snap instead of glide on block changes and reflows.
5. **Motivating progress.** Progress/ETA cover the main text only by default (stop at the first
   Acknowledgements/References/Appendix heading past the first third of the document).
6. **Subtle feedback for navigation.** Briefly highlight where a jump landed (after the smooth scroll
   arrives, not during), and the originating link on Go back.
7. **Squarer, plainer chrome.** Corner roles: tiny 3, control 4, panel 6 px, pills 999; only the play
   button keeps 10. No streaks or gamification; rewards scale with what was actually read.
8. **Key feedback.** A mode or WPM change by key makes only that pill / number fade up through the
   calm bar and settle (`keyFeedback`); `prefers-reduced-motion` gets a static outline.

## Mode semantics (keep these distinct)

- **Guided:** paced cursor (word pill + sentence wash), auto-scroll while playing. Paused, it only
  scrolls when the target is off screen.
- **Reader (`prose`):** self-paced. A *line focus* band (a straight accent bar plus a soft wash; a line,
  not a sentence) moves only on click, ↑/↓ (Shift = paragraph), or `'`, and stays put while you
  scroll. Clicks never scroll; ↑/↓ scroll the view back to the line when it is off screen. A separate
  passive *reading position* follows *your* scrolling and drives progress / ETA / section / session
  restore; the line shows as a red tick on the progress bar and a "Your line" button when off
  screen. Space / Play from Reader resumes the paced mode used last (`lastPacedMode`), starting at
  whichever position moved most recently.
- **End of the main text:** Reader has an artificial last line, the quiet "End" marker (before the
  collapsed-section stubs). The line focus moves onto it (↓ past the last line, or a click), and the
  reading position reaching it counts too; it marks finishing (completion + stats) and offers the
  hidden sections, once per sitting. Paced modes stop at the end on their own.
- **Sequencing at the end:** the finishing celebration plays first; the section chooser waits for it
  (`engine.completionShown()`, called by CelebrationLayer when the effect ends, at once for reduced
  motion; 3.2 s fallback timer) and shows at once when there is no effect. Never both on screen. Keys
  go to the card only once it is shown; Play during the wait skips to the chooser. Reading a collapsed
  section to its end offers the rest without a second completion.
- **Sections marked unread (skipped):** keyed by the heading's first token (`unreadSections`,
  persisted in the reading session as `unread`); a section runs to the next heading of the same or a
  higher level, so subsections are included. Their words are not counted by the sitting tracker (and
  are taken back if already counted; stats deltas can be negative, clamped at 0), and they are left
  out of the time left. Toggles: right-click menu, the outline row's hover button, the palette. Shown
  as a gutter tag on the heading (attribute + CSS, no reflow), muted outline rows, and a hatched span
  on the progress line.
- **View-only jumps** (in-page links, outline, palette, progress bar, highlights, search, card "Go
  to"): `engine.navigate(token, reason)` peeks in Reader (view moves, line / cursor / reading position
  stay; the reading position stays frozen until you scroll yourself) and seeks in paced modes
  (remembering the cursor). Every jump pushes a `BackEntry` with a token anchor; Go back (button or
  Backspace) restores it, and its hover label comes from `BACK_LABELS` ("Back to before search").
  One search session or one progress-bar drag is one entry (`endJumpRun`).
- **Collapsed back matter:** References, Appendix (acknowledgements, supplementary and other back
  matter fold in) and Comments (ingestion adds a synthetic "Comments" heading) collapse by default
  (`collapse*` settings) into a one-line stub. Playback stops at the end of the main text and the
  section chooser card lists what is left (arrows select, Enter/Space reads one, Esc returns to
  Reader); a link or search hit into a section expands it.
- **Nudges (paced modes):** the blink nudge fades the word out and back at a sentence end every
  `blinkNudgeIntervalSec`; the rest card ("Look far away", whole-second countdown) appears at a
  paragraph end every `restNudgeIntervalMin` and swallows all other keys; Esc or holding Space for
  `restNudgeHoldToSkipMs` skips it (a Space tap does nothing). Back-step on resume steps back a word or two after a pause of a
  few seconds (also after `.`). Owner prefers few coarse settings over many fine ones: one
  `blinkNudgeLengthMs` (split by `blinkFadeTimings`) and one `resumeEaseStrength` level
  (`src/shared/resume-ease.ts`) replace the old fine values, which are read only by the v5
  migration (`SettingsStep` `derive`) and otherwise pass through storage untouched.
- **Continue on phone:** palette, right-click menu and the popup's Read tab (`src/shared/continue-link.ts`,
  `ContinueCard.tsx`, `popup-continue*.ts(x)`, lazy-loaded); the web side resolves `#at=&q=&w=`.
- **A finish needs a fair share:** reaching the end counts as finishing (completion, celebration,
  "finished" in stats) only when the words read this sitting are at least `FINISH_FAIR_SHARE` (50 %,
  `src/engine/read-tracker.ts`) of the main-text words from where the sitting started to the end. A
  G-jump to the end still offers the hidden sections, without a finish.
- **Figures in RSVP / Split:** `figurePolicy` etc. (`pause-card` by default) pause on the figure and
  show it in the media inspector. Markdown images inside running text become their own figure blocks
  (like an inline `<img>` in HTML); linked images (badges) stay as alt text.
- **Finishing:** reward tiers by words read *this sitting* (glow / HUD line / inline rule after the
  last paragraph), plus a canvas effect (`completionEffect`: `burn` default, `confetti`, `off`) drawn
  by `CelebrationLayer` over the whole shell: the end rule burns in, then a fountain from its end
  point forms the words-read number centred on that point. Intensity is a log scale of words read
  (300 ≈ 0.1, 3,000 ≈ 0.5, 15,000 = 1); the number is skipped below 0.15. Without an on-screen
  rule (short tiers, RSVP, scrolled away) it burns a canvas-only rule near the foot of the stage.
  Statistics (today / week from Monday / month / total, speed trend) live in `storage.local`.

## Keyboard map (defaults; every action is rebindable)

Space play/pause (RSVP pause shows the full text) · `.` play/pause in place (RSVP stays on the word
with faint context either side) · `,`/`s` slower · `/`/`d` faster · `w` speed ramp · `-`/`=` (and
`[`/`]`) reading text size only · ←/→ word · ↑/↓ paragraph (Reader: line; Shift: paragraph) ·
`j`/`k` hold-to-glide scroll · Ctrl+d / Ctrl+u half page · `g g`/`G` top/bottom · `'` back to your
line · Backspace go back · `r` rewind sentence · `m` cycle mode · `1`–`4` RSVP / Guided / Split /
Reader · `b` bookmark · `v` read aloud · `c` hide citations · `a` dim asides · `i` card for the nearest reference ·
Ctrl/⌘+K palette · Ctrl/⌘+F search (F3 / Ctrl/⌘+G next, Shift for previous; Enter / Shift+Enter in
the search field) · Ctrl/⌘+, all settings · `?` shortcut table (hold: key caps on the controls) · Esc
close (fixed).

- **One registry, one dispatcher.** Actions live in `src/shared/actions.ts` (id, label, modes,
  scope `reader` | `card` | `search`, default keys, `hold`); `src/shared/keymap.ts` parses chords
  (`Mod+f`, `Shift+ArrowUp`, two-key sequences like `g g` with a 600 ms window), resolves events and
  finds conflicts (same key, same scope, overlapping modes). `useKeyDispatcher` in `ReaderApp` is
  the only key handler; register behaviour in its `handlers` map, never with a new window listener.
  Stage actions go through the `StageHandle` (`src/ui/stage-handle.ts`). Key matching is
  case-sensitive (`g` vs `Shift+g`).
- User overrides live in sync storage `novaKeymap` (`{ v: 1, overrides }`, overrides only, at most 4
  keys per action). Tooltips, key caps, the `?` table and palette badges all read `keysFor`, so never
  hard-code a key name in UI text.

## Settings model

- `src/shared/setting-descriptors.ts` is the single source: one descriptor per key (label,
  description, group, control and range, keywords, `simple`, `enabledWhen`, optional `info` text).
  Defaults, validation (`validateSettings`), the All settings sheet / options page, its search and
  the simple panel all come from it. To add a setting: add the field to `NovaSettings`
  (`src/shared/settings.ts`) and a descriptor; a test fails if one is missing.
- Stored in sync `novaSettingsV3` (v2's `novaSettings` / `rsvpSettings` are read once to migrate and
  never written, so a v2 install on another synced machine cannot clobber v3). Unknown keys pass
  through untouched.
- Changing an existing default does not reach existing installs on its own: add a `SETTINGS_STEPS`
  entry (bump `SETTINGS_VERSION`); it changes the value only if it still equals the old default.
- Reading statistics: local `novaStats`; the background worker is the **only writer**
  (`NOVA_STATS_ADD` messages, serialized there) because the overlay and reader pages run in
  different origins and would lose words racing each other.

## Fonts and tokens

- Bundled fonts (SIL OFL 1.1, latin subset from `@fontsource`): Atkinson Hyperlegible Next (default,
  incl. 600), Source Serif 4, Inter, Literata, JetBrains Mono, plus system. To add one: install the
  `@fontsource` package (check its licence), add its faces to `src/shared/font-list.json` (read by
  both `scripts/build.mjs` and `font-faces.ts`), then `FONT_STACK_MAP` and the font option list in
  the descriptors. `rsvpFontFamily` ('same' by default) sets `--nova-font-rsvp`.
- Design tokens are in `src/ui/styles/tokens.css`: corner roles, type scale, weights, spacing,
  durations / easings, three shadows, named z-index layers (`--nova-z-*`), `--nova-accent-text`.
  Use them for new UI instead of literals. Reading overlays (word pill, line band) keep their own
  tuned motion.
- **One red.** Every red role (fills, the RSVP letter, word pill, outlines, focus line, active
  text, progress) is the logo red `--nova-red` (#e63946) in every theme, with `--nova-on-red`
  (white) for text on it. The only other red is `--nova-red-wash` (alpha 0.12 for light/sepia, 0.16
  for dark/oled) for washes and soft highlights. Never add a per-theme red or a `color-mix` of the
  red; a button on red must set `color: var(--nova-on-red)` with enough specificity to beat
  `button { color: inherit }` resets. A disabled red button goes neutral (subtle background, faint text),
  never a faded red.

## Content extraction traps (src/ingestion/html-ingestor.ts)

- **Defuddle deletes elements by class name.** `a.ltx_ref` (arXiv cross-refs and citations) and
  anything classed `*appendix*` vanish. `protectInPageReferences` strips those classes before
  extraction; keep it in front of Defuddle and test with a real arXiv page. jsdom's Defuddle behaves
  differently (it errors and falls back), so confirm extraction in a real browser.
- arXiv citations (`#bib…` links) are unwrapped to plain text so our citation detector can collapse
  them; letting Defuddle keep them as links turns them into bare footnote numbers.
- arXiv footnotes are inline `span.ltx_note.ltx_role_footnote` with no link. `extractInlineNotes`
  registers them and leaves a class-less `<sup><a href="#nova-note-N">` (Defuddle rewrites
  `#fn…`/`#footnote…` links and strips unknown data attributes).
- In-page link targets are matched to blocks by heading/caption text (`doc.anchors`), because
  extractors strip ids. Prefer a figure's direct `:scope > figcaption` over sub-figure captions.

- **Formulas:** `<math>` (and KaTeX/MathJax MathML layers) become `nova-math` with `data-linear`
  (compact readable form: `d(sᵢ,s₀)`, no whitespace / `-` / `/`, so it stays one token) and
  `data-mathml` (sanitized through the allowlist in `src/ingestion/mathml.ts`). Tokens get
  `TokenFlag.Math`; `doc.math` maps linear form (or `block:` + TeX) → MathML, rendered natively by
  the reader and RSVP. Formulas are paced 2× + 0.25× per symbol (max 6×).
- **Emphasis by class:** `span.ltx_font_bold` / `ltx_font_italic` / inline `font-weight` styles are
  wrapped in real `<strong>`/`<em>` before extraction (`normalizeStyledEmphasis`).

## Rendering traps (src/ui/ProseStage.tsx)

- The CSS Highlight API can't do border-radius or masks; the word pill is a positioned overlay with a
  counter-translated white clone of the block.
- Typography CSS variables are set on the stage root so a reflow happens in ProseStage's own commit:
  measure the anchor during render (old layout), restore in a layout effect, then redraw overlays.
- Overlays (pill, line band) must be re-measured in the same frame as a reflow; turn transitions off
  while resizing or the overlay visibly lags and slides.
- Smooth scrolls continue toward their old target if you set `scrollTop` mid-animation; flash
  effects should wait for `scrollend`.
- Hidden preview panes pause animation frames and scroll events — keep the pane visible when testing.
- **Preact and unkeyed conditional children:** `{cond && <span/>}` renders `''` when `cond` is an
  empty string, and Preact then reuses a sibling's DOM node for the next span (this made the
  previous RSVP word flash). Use `cond ? <x/> : null` and key siblings that come and go.
- **The in-page overlay is a shadow root.** Every stylesheet must also be in `content.ts`'s
  concatenation (a parity test checks it), every CSS highlight name must be in `HIGHLIGHT_NAMES`, and
  `@property` is ignored there, so animate with plain opacity/transform rather than registered custom
  properties.
- Hover cards, footnote/citation/figure previews: one layer (`src/ui/cards/HoverCardLayer.tsx`)
  listening on the root; the stages only mark trigger elements.
- **Phones:** size to the viewport with `100dvh` (after a `100vh` fallback); on Android `100vh` and
  `height: 100%` on `html` are the toolbar-hidden height, which hid the bottom bar behind Edge's
  toolbar. A tap also fires emulated `mouseenter` and focus, with no `mouseleave` to undo them:
  anything opened on hover/focus needs a touch path (see `OutlineRail`). Keyboard hints hide under
  `(hover: none) and (pointer: coarse)`.
- **Timers that must outlive an effect** (e.g. "hide this hint in 2 s") get their own effect keyed
  on the state they reset; the blink hint's timer lived in the nudge effect, whose cleanup ran when
  the engine cleared the nudge, so the hint never hid.
- **Touch gesture map (paced modes, `src/ui/touch/gesture.ts`):** RSVP word area: drag up/down =
  speed ratchet (one `wpmStep` per 30 px per stroke, readout above the word); playing: tap toggles,
  hold peeks; paused: side thirds step a word (hold repeats, gently accelerating), centre third plays,
  sideways drag scrubs (40 px per word). A tap on the RSVP word pauses *in place*. Guided keeps
  vertical scrolling. Overlays and indicators never sit on the reading text. Touch hints retire after
  2 uses (`src/ui/feedback/hints.ts`).
- **Phone layout** (`src/ui/phone/`): touch-only devices only (`PHONE_NEEDS_TOUCH`); bottom row
  (mode chip, play, WPM) with a pull-up sheet, one-line top band that fades when calm, slim bars and
  side captions in landscape. The sheet's "Search commands" row opens the command palette (which
  has a close button and keyboard-aware sizing on touch). The outline rail stays at the left edge
  in every mode (`phoneRailVisibility` → `data-rail`: shown awake, faint calm, hidden in RSVP
  while playing); the prose text gets a 34 px left margin there so the rail never sits on it.
- jsdom has no `onpointer*` properties, so Preact listens for `PointerDown` (camel case) there;
  tests dispatch that name (see `tests/media-zoom.test.tsx`).

## Working with agents on this repo

- Worktrees created by the agent tooling have come up on the web reader's `main` instead of
  `extension-v3`/`extension`; check `git log` first and reset the branch before working.
- When several agents work in parallel, give each a disjoint set of files and freeze shared
  interfaces (settings keys, action ids, engine signatures) before they start.

## Known limitations / follow-ups

- Vimium (and similar) intercept keys before the in-page overlay; reader tab/window/side panel are
  unaffected. A real fix is rendering the overlay in an extension-origin iframe.
- Some figures are still dropped by Defuddle (e.g. Figure 7 in arXiv 2312.09390).
