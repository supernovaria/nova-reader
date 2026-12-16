/**
 * In-document search index. Foundations stub: the types are final, the index finds
 * nothing until the search stream fills it in.
 */
import type { NovaDocument } from '../shared/types';

export interface SearchHit {
  id: number;
  kind: 'text' | 'caption' | 'table' | 'code' | 'footnote';
  startToken: number;
  /** inclusive */
  endToken: number;
  blockId: number;
  sectionTitle: string;
  snippet: { before: string; match: string; after: string };
  /** Position in the document, 0..1 (for marks on the progress bar) */
  ratio: number;
  /** Inside a collapsed section */
  hidden: boolean;
}

export interface SearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  limit?: number;
}

export interface SearchIndex {
  search(query: string, options?: SearchOptions): SearchHit[];
}

/** Memoised per document id. Folds case, diacritics, ligatures and hyphens. */
export function buildSearchIndex(_doc: NovaDocument): SearchIndex {
  return { search: () => [] };
}
