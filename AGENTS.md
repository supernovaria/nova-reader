# Nova Reader — agent instructions

Nova Reader is a Chrome MV3 extension for reading articles and papers (mostly arXiv / research HTML)
with RSVP, Guided, Split and Reader modes. Preact + signals, esbuild, Vitest (jsdom). This file holds
the owner's preferences and the project traps learned while building v2; keep it current when a
round of work teaches something new.

## Repository layout

This extension lives on the **`extension` branch** of `github.com/supernovaria/nova-reader`.
That repo's **`main` branch is the separate web reader (PWA)** and is published to GitHub Pages
(supernovaria.github.io/nova-reader) — push extension work to `extension`, and leave `main` alone
unless the owner asks. Planned: rebuild the web reader from this codebase (one codebase, extension +
web builds), after which `extension` becomes the new `main`.

## Commands

```bash
pnpm exec tsc --noEmit     # typecheck (run after every edit batch)
pnpm exec vitest run       # all tests (keep them green; add tests for new behavior)
pnpm run build             # writes dist/ — the owner loads the unpacked extension from here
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

## Design principles (the owner's taste)

1. **Calm, low-chrome reading.** UI fades while reading (top HUD, bottom bar, outline rail) and wakes
   only on deliberate movement (≥30 px travel) or near the screen edges. Prefer subtle: thin lines
   (progress bar 2 px), low opacity, faint ticks.
2. **Never disrupt the reader's place.** Any reflow (text size `-`/`=`, font, line height, width drag
   or presets) keeps the focused line or highlighted word at the same screen height. Buttons that
   appear/disappear must not shift other UI (reserved fixed-width slots, `visibility` not `display`).
   Jumps that only *look* somewhere (section/figure links) move the view, keep the reading position
   where it was, and offer "Go back".
3. **Outline for active UI states.** Red outline + slightly reddish text on a transparent background
   for buttons/chips. (In-text highlights like the sentence wash keep their soft fill.)
4. **The active word:** solid red, rounded pill with white text that *glides* between words, drawn as
   a mask (only glyphs under the red turn white). Snap instead of glide on block changes and reflows.
5. **Motivating progress.** Progress/ETA cover the main text only by default (stop at the first
   Acknowledgements/References/Appendix heading past the first third of the document).
6. **Subtle feedback for navigation.** Briefly highlight where a jump landed (after the smooth scroll
   arrives, not during), and the originating link on Go back.

## Mode semantics (keep these distinct)

- **Guided:** paced cursor (word pill + sentence wash), auto-scroll while playing.
- **Reader (`prose`):** self-paced. A *line focus* band (a line, not a sentence) moves only on
  click, ↑/↓ (Shift = paragraph), or `'`, and stays put while you scroll. A separate passive *reading position*
  follows scrolling and drives progress / ETA / section / session restore; the line shows as a red
  tick on the progress bar and a "Your line" button when off screen. Play from Reader resumes the
  paced mode used last (`lastPacedMode` setting; Guided until another one is used), starting at
  whichever position moved most recently.

## Keyboard map (no modifiers unless noted)

Space play/pause (RSVP pause shows the full text) · `.` play/pause in place (RSVP stays on the word
with faint context either side) · `,`/`s` slower · `/`/`d` faster · `-`/`=` (and `[`/`]`) reading text size
only · ←/→ word · ↑/↓ paragraph (Reader: line; Shift: paragraph) · `j`/`k` hold-to-glide scroll ·
Ctrl+d / Ctrl+u half page · `gg`/`G` top/bottom · `'` back to your line · Backspace go back after a
link jump · `r` rewind sentence · `m` cycle mode · `1`–`4` RSVP / Guided / Split / Reader · `b` bookmark · `v` TTS · `c` citations · Ctrl/⌘+K palette.
Leave keys the user has rebound in settings to that binding (check the `key*` settings before
handling a key).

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

## Known limitations / follow-ups

- Vimium (and similar) intercept keys before the in-page overlay; reader tab/window/side panel are
  unaffected. A real fix is rendering the overlay in an extension-origin iframe.
- Some figures are still dropped by Defuddle (e.g. Figure 7 in arXiv 2312.09390).
