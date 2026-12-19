/**
 * Search (Ctrl/⌘+F): a results panel along the right edge of the reading area
 * (docked under the top bar on narrow windows). Typing shows the first match after
 * your place without committing to it; Enter / F3 / a click on a result goes there.
 * In Reader that only moves the view (Go back returns: "Back to before search");
 * in Guided / Split / RSVP it moves the cursor.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { buildSearchIndex, type SearchHit } from '../../search/search-index';
import type { IReaderEngine } from '../../shared/types';
import type { StageHandleRef } from '../stage-handle';
import { clearSearchPaint, paintSearch } from './paint';
import { revealTokens } from './reveal';
import {
  closeSearch,
  searchState,
  selectSearchHit,
  setSearchResults,
  stepSearch,
} from './search-state';

export interface SearchPanelProps {
  engine: IReaderEngine;
  /** The text stage, for painting matches (null while RSVP is showing) */
  stageRef: StageHandleRef;
}

const RESULT_LIMIT = 1000;
/** The side panel's width range; with less room beside the text column it docks under the top bar */
const PANEL_MIN = 260;
const PANEL_MAX = 320;
const PANEL_GAP = 12;

/** Side panel width that fits in the margin right of the text column, or null to dock */
function sidePanelWidth(root: Node | null): number | null {
  const scope = root as unknown as ParentNode | null;
  const viewport = scope?.querySelector?.('.nova-stage-viewport')?.getBoundingClientRect();
  const article = scope
    ?.querySelector?.('.nova-prose-scroller:not(.nova-prose-scroller--compact) .nova-prose-article')
    ?.getBoundingClientRect();
  if (!viewport || viewport.width === 0) return PANEL_MAX;
  // RSVP and Split: no wide column to keep clear
  if (!article || article.width === 0) return viewport.width >= 720 ? PANEL_MAX : null;
  const room = Math.floor(viewport.right - article.right - PANEL_GAP);
  return room >= PANEL_MIN ? Math.min(PANEL_MAX, room) : null;
}

const KIND_LABEL: Record<SearchHit['kind'], string> = {
  text: '',
  caption: 'Caption',
  table: 'Table',
  code: 'Code',
  footnote: 'Footnote',
};

/** The token the view is at: Reader's reading line, otherwise the cursor */
function placeToken(engine: IReaderEngine, stageRef: StageHandleRef): number {
  if (engine.mode.value === 'prose') {
    const anchor = stageRef.current?.viewAnchor();
    if (anchor) return anchor.token;
  }
  return engine.currentIndex.value;
}

/** First hit at or after `token`, wrapping to the first one */
function firstHitFrom(hits: SearchHit[], token: number): number {
  if (hits.length === 0) return -1;
  const i = hits.findIndex((h) => h.startToken >= token);
  return i === -1 ? 0 : i;
}

function selectionText(root: Node | null): string {
  const holder = root as unknown as { getSelection?: () => Selection | null } | null;
  const sel = holder?.getSelection?.() ?? (typeof document !== 'undefined' ? document.getSelection() : null);
  const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
  return text.length > 0 && text.length <= 80 ? text : '';
}

function ChevronIcon({ up }: { up: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d={up ? 'M4 10l4-4 4 4' : 'M4 6l4 4 4-4'}
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
    </svg>
  );
}

/** Overlay layers drawn over the text (word pill and its copy, line band) */
const OVERLAY_SELECTOR = '.nova-word-pill-layer, .nova-line-focus';

function isOverlayMutation(rec: MutationRecord): boolean {
  const el = rec.target instanceof Element ? rec.target : rec.target.parentElement;
  return !!el?.closest(OVERLAY_SELECTOR);
}

export function SearchPanel({ engine, stageRef }: SearchPanelProps) {
  const s = searchState.value;
  const doc = engine.doc.value;
  const hidden = engine.hiddenSections.value;
  const mode = engine.mode.value;
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const [sideWidth, setSideWidth] = useState<number | null>(PANEL_MAX);

  // Beside the text column when it fits, docked under the top bar when it does not
  useLayoutEffect(() => {
    if (!s.open) return;
    const root = panelRef.current?.getRootNode() ?? null;
    const measure = () => setSideWidth(sidePanelWidth(root));
    measure();
    const viewport = (root as unknown as ParentNode | null)?.querySelector?.('.nova-stage-viewport');
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [s.open, mode, engine.settings.value.proseMeasureCh, engine.settings.value.proseFontSize]);

  const runSearch = (query: string, keepToken?: number) => {
    if (!doc || !query.trim()) {
      setSearchResults(query, [], -1);
      return;
    }
    const hits = buildSearchIndex(doc).search(query, { hiddenRanges: hidden, limit: RESULT_LIMIT });
    let active: number;
    if (keepToken !== undefined) {
      const same = hits.findIndex((h) => h.startToken === keepToken);
      active = same !== -1 ? same : firstHitFrom(hits, keepToken);
    } else {
      active = firstHitFrom(hits, placeToken(engine, stageRef));
    }
    setSearchResults(query, hits, active);
  };

  // Opening (and Ctrl+F while open): focus the field; take a short selection as the query
  useEffect(() => {
    if (!s.open) {
      // A search session was one jump: the next search gets its own Go back
      if (wasOpen.current) engine.endJumpRun();
      wasOpen.current = false;
      return;
    }
    const input = inputRef.current;
    if (!wasOpen.current) {
      wasOpen.current = true;
      const picked = selectionText(panelRef.current?.getRootNode() ?? null);
      if (picked && picked !== s.query) runSearch(picked);
      else if (s.query) runSearch(s.query);
    }
    input?.focus();
    input?.select();
  }, [s.open, s.focusSeq]);

  // The document or the collapsed sections changed: search again, keeping the current match
  useEffect(() => {
    const cur = searchState.value;
    if (!cur.open || !cur.query) return;
    runSearch(cur.query, cur.hits[cur.active]?.startToken);
  }, [doc, hidden]);

  // Show the current match
  useEffect(() => {
    const cur = searchState.value;
    if (!cur.open) return;
    const hit = cur.hits[cur.active];
    if (!hit) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-hit="${cur.active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
    if (cur.revealKind === 'preview') {
      // Typing never moves a playing cursor or the RSVP word
      if (engine.playing.value || engine.mode.value === 'rsvp') return;
      revealTokens({ engine, stageRef, start: hit.startToken, end: hit.endToken, reason: 'search', how: 'view' });
    } else {
      revealTokens({ engine, stageRef, start: hit.startToken, end: hit.endToken, reason: 'search', how: 'seek' });
    }
  }, [s.revealSeq]);

  // Paint matches; repaint when the stage rebuilds its text (reflow, expanded section)
  useEffect(() => {
    if (!s.open) {
      clearSearchPaint();
      return;
    }
    let frame = 0;
    const paint = () => {
      frame = 0;
      const cur = searchState.value;
      paintSearch(stageRef.current, cur.hits, cur.active, cur.query);
    };
    paint();
    const root = panelRef.current?.getRootNode() as Document | ShadowRoot | undefined;
    const scroller = root?.querySelector?.('.nova-prose-scroller:not(.nova-prose-scroller--compact)');
    let observer: MutationObserver | null = null;
    if (scroller && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver((records) => {
        // The word pill's white copy of the block is rebuilt as the cursor moves: not text
        if (records.every(isOverlayMutation)) return;
        if (!frame) frame = requestAnimationFrame(paint);
      });
      observer.observe(scroller, { childList: true, subtree: true });
    }
    return () => {
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [s.open, s.hits, s.active, mode, doc]);

  useEffect(() => () => clearSearchPaint(), []);

  if (!s.open) return null;

  const count = s.hits.length;
  const countText = !s.query.trim()
    ? ''
    : count === 0
      ? 'No matches'
      : `${s.active + 1} of ${count}${count >= RESULT_LIMIT ? '+' : ''}`;

  return (
    <aside
      ref={panelRef}
      class={sideWidth === null ? 'nova-search-panel is-docked' : 'nova-search-panel'}
      style={sideWidth === null ? undefined : { width: `${sideWidth}px` }}
      role="search"
      aria-label="Search in text"
    >
      <div class="nova-search-bar">
        <input
          ref={inputRef}
          class="nova-search-input"
          type="text"
          placeholder="Find in text"
          aria-label="Find in text"
          spellcheck={false}
          autocomplete="off"
          value={s.query}
          onInput={(e) => runSearch((e.currentTarget as HTMLInputElement).value)}
        />
        <span class={count === 0 && s.query.trim() ? 'nova-search-count is-none' : 'nova-search-count'} aria-live="polite">
          {countText}
        </span>
        <button
          type="button"
          class="nova-search-btn"
          title="Previous match"
          aria-label="Previous match"
          disabled={count === 0}
          onClick={() => stepSearch(-1)}
        >
          <ChevronIcon up />
        </button>
        <button
          type="button"
          class="nova-search-btn"
          title="Next match"
          aria-label="Next match"
          disabled={count === 0}
          onClick={() => stepSearch(1)}
        >
          <ChevronIcon up={false} />
        </button>
        <button type="button" class="nova-search-btn" title="Close" aria-label="Close search" onClick={() => closeSearch()}>
          <CloseIcon />
        </button>
      </div>
      {count > 0 && (
        <div ref={listRef} class="nova-search-list" role="listbox" aria-label="Matches">
          {s.hits.map((hit, i) => {
            const where = [hit.sectionTitle, KIND_LABEL[hit.kind], hit.hidden ? 'collapsed' : '']
              .filter(Boolean)
              .join(' · ');
            return (
              <button
                key={hit.id}
                type="button"
                role="option"
                aria-selected={i === s.active}
                data-hit={i}
                class={i === s.active ? 'nova-search-row is-active' : 'nova-search-row'}
                onClick={() => selectSearchHit(i)}
              >
                <span class="nova-search-snippet">
                  {hit.snippet.before}
                  <b>{hit.snippet.match}</b>
                  {hit.snippet.after}
                </span>
                {where && <span class="nova-search-where">{where}</span>}
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
}
