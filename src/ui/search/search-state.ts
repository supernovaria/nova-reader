import { signal } from '@preact/signals';
import type { SearchHit } from '../../search/search-index';

export interface SearchState {
  open: boolean;
  query: string;
  hits: SearchHit[];
  /** Index into hits of the current match, -1 for none */
  active: number;
}

export const searchState = signal<SearchState>({ open: false, query: '', hits: [], active: -1 });

export function openSearch(): void {
  if (!searchState.value.open) searchState.value = { ...searchState.value, open: true };
}

export function closeSearch(): void {
  if (searchState.value.open) searchState.value = { ...searchState.value, open: false };
}

/** Moves to the next (1) or previous (-1) match, wrapping around */
export function stepSearch(delta: 1 | -1): void {
  const s = searchState.value;
  if (s.hits.length === 0) return;
  const next = (s.active + delta + s.hits.length) % s.hits.length;
  searchState.value = { ...s, active: next };
}
