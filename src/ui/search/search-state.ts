import { computed, signal } from '@preact/signals';
import type { SearchHit } from '../../search/search-index';

export interface SearchState {
  open: boolean;
  query: string;
  hits: SearchHit[];
  /** Index into hits of the current match, -1 for none */
  active: number;
  /** Bumped by openSearch so the panel focuses and selects its field again */
  focusSeq: number;
  /** Bumped whenever the active match should be shown */
  revealSeq: number;
  /**
   * preview: typing; show the match without committing (Reader: view only, paced
   * modes: nothing moves). commit: Enter / F3 / a click on a result.
   */
  revealKind: 'preview' | 'commit';
}

export const searchState = signal<SearchState>({
  open: false,
  query: '',
  hits: [],
  active: -1,
  focusSeq: 0,
  revealSeq: 0,
  revealKind: 'preview',
});

export function openSearch(): void {
  const s = searchState.value;
  searchState.value = { ...s, open: true, focusSeq: s.focusSeq + 1 };
}

export function closeSearch(): void {
  if (searchState.value.open) searchState.value = { ...searchState.value, open: false };
}

/** Moves to the next (1) or previous (-1) match, wrapping around; opens search when closed */
export function stepSearch(delta: 1 | -1): void {
  const s = searchState.value;
  if (!s.open) {
    openSearch();
    return;
  }
  if (s.hits.length === 0) return;
  const next = s.active < 0 ? (delta === 1 ? 0 : s.hits.length - 1) : (s.active + delta + s.hits.length) % s.hits.length;
  searchState.value = { ...s, active: next, revealSeq: s.revealSeq + 1, revealKind: 'commit' };
}

/** Makes `index` the current match and shows it (a click on a result) */
export function selectSearchHit(index: number): void {
  const s = searchState.value;
  if (index < 0 || index >= s.hits.length) return;
  searchState.value = { ...s, active: index, revealSeq: s.revealSeq + 1, revealKind: 'commit' };
}

/** New query results; `active` is previewed (not committed) */
export function setSearchResults(query: string, hits: SearchHit[], active: number): void {
  const s = searchState.value;
  searchState.value = {
    ...s,
    query,
    hits,
    active,
    revealSeq: active >= 0 && query !== s.query ? s.revealSeq + 1 : s.revealSeq,
    revealKind: 'preview',
  };
}

/** Where the matches are (0..1 of the document) while search is open, for the progress bar */
export const searchMarks = computed<{ ratios: number[]; active: number | null }>(() => {
  const s = searchState.value;
  if (!s.open || s.hits.length === 0) return { ratios: [], active: null };
  return { ratios: s.hits.map((h) => h.ratio), active: s.active >= 0 ? s.hits[s.active]?.ratio ?? null : null };
});
