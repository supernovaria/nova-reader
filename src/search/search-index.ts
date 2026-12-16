/**
 * In-document search index.
 *
 * The running text is one string (token displays joined by spaces) with a map from
 * each character to its token, so phrases match across tokens. Captions, tables,
 * code and footnotes are searched separately and land on their block's (or the
 * referencing marker's) token. Matching folds case, diacritics, ligatures, quote
 * variants and hyphens (see ./fold). Built once per document and cached.
 */
import { TokenFlag, type Block, type NovaDocument } from '../shared/types';
import { foldText, foldWithMap, isWordChar, type FoldedText } from './fold';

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
  /** Most hits returned (default 1000) */
  limit?: number;
  /** Token ranges (end exclusive) that are collapsed right now; their hits get hidden: true */
  hiddenRanges?: readonly { startToken: number; endToken: number }[];
}

export interface SearchIndex {
  search(query: string, options?: SearchOptions): SearchHit[];
}

const DEFAULT_LIMIT = 1000;
/** Characters of context either side of a match in a snippet */
const SNIPPET_SIDE = 30;

/** The running text of a document and which token each character belongs to */
export interface TokenText {
  /** Token displays joined with single spaces (media placeholders left out) */
  text: string;
  /** Token index for each UTF-16 unit of `text` (separators map to the token before) */
  tokenAt: Int32Array;
}

export function buildTokenText(doc: NovaDocument): TokenText {
  const parts: string[] = [];
  const owners: number[] = [];
  let length = 0;
  for (const tok of doc.tokens) {
    if (tok.flags & TokenFlag.InspectableMedia) continue;
    const text = tok.display;
    if (!text) continue;
    if (length > 0) {
      parts.push(' ');
      owners.push(owners[owners.length - 1]);
      length += 1;
    }
    parts.push(text);
    for (let k = 0; k < text.length; k++) owners.push(tok.index);
    length += text.length;
  }
  return { text: parts.join(''), tokenAt: Int32Array.from(owners) };
}

interface Field {
  kind: SearchHit['kind'];
  token: number;
  blockId: number;
  text: string;
}

function blockToken(block: Block): number | null {
  if ('tokenIndex' in block) return block.tokenIndex;
  if ('startToken' in block) return block.startToken;
  return null;
}

/** Captions, tables, code and footnote texts, each tied to one token */
function collectFields(doc: NovaDocument): Field[] {
  const fields: Field[] = [];
  for (const block of doc.blocks) {
    const token = blockToken(block);
    if (token === null) continue;
    if (block.type === 'figure') {
      const text = block.captionText || block.alt;
      if (text) fields.push({ kind: 'caption', token, blockId: block.id, text });
    } else if (block.type === 'table') {
      const rows = [block.headers, ...block.rows].map((r) => r.join(' · ')).filter(Boolean);
      if (rows.length) fields.push({ kind: 'table', token, blockId: block.id, text: rows.join(' / ') });
    } else if (block.type === 'code-block') {
      if (block.code) fields.push({ kind: 'code', token, blockId: block.id, text: block.code });
    }
  }
  const footnoteToken = new Map<string, number>();
  for (const tok of doc.tokens) {
    if (tok.footnoteId && !footnoteToken.has(tok.footnoteId)) footnoteToken.set(tok.footnoteId, tok.index);
  }
  for (const fn of Object.values(doc.footnotes ?? {})) {
    const token = footnoteToken.get(fn.id);
    if (token === undefined || !fn.text) continue;
    fields.push({ kind: 'footnote', token, blockId: doc.tokens[token]?.blockId ?? -1, text: fn.text });
  }
  return fields;
}

/** Up to SNIPPET_SIDE characters either side, cut at a word boundary, with ellipses */
function makeSnippet(original: string, start: number, end: number): SearchHit['snippet'] {
  let from = Math.max(0, start - SNIPPET_SIDE);
  if (from > 0) {
    const space = original.indexOf(' ', from);
    if (space !== -1 && space < start) from = space + 1;
  }
  let to = Math.min(original.length, end + SNIPPET_SIDE);
  if (to < original.length) {
    const space = original.lastIndexOf(' ', to);
    if (space > end) to = space;
  }
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  return {
    before: (from > 0 ? '…' : '') + flat(original.slice(from, start)),
    match: flat(original.slice(start, end)),
    after: flat(original.slice(end, to)) + (to < original.length ? '…' : ''),
  };
}

/** Every start offset of `needle` in `hay`, optionally only at word boundaries */
function findAll(hay: string, needle: string, wholeWord: boolean, max: number): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let at = hay.indexOf(needle); at !== -1 && out.length < max; at = hay.indexOf(needle, at + 1)) {
    if (wholeWord && (isWordChar(hay[at - 1]) || isWordChar(hay[at + needle.length]))) continue;
    out.push(at);
  }
  return out;
}

class DocSearchIndex implements SearchIndex {
  private tokenText: TokenText;
  private folded = new Map<boolean, FoldedText>();
  private fields: Field[];
  private foldedFields = new Map<boolean, FoldedText[]>();

  constructor(private readonly doc: NovaDocument) {
    this.tokenText = buildTokenText(doc);
    this.fields = collectFields(doc);
  }

  private foldedText(caseSensitive: boolean): FoldedText {
    let f = this.folded.get(caseSensitive);
    if (!f) {
      f = foldWithMap(this.tokenText.text, caseSensitive);
      this.folded.set(caseSensitive, f);
    }
    return f;
  }

  private foldedFieldTexts(caseSensitive: boolean): FoldedText[] {
    let f = this.foldedFields.get(caseSensitive);
    if (!f) {
      f = this.fields.map((field) => foldWithMap(field.text, caseSensitive));
      this.foldedFields.set(caseSensitive, f);
    }
    return f;
  }

  private sectionTitle(token: number): string {
    const tok = this.doc.tokens[token];
    if (!tok || tok.headingIndex < 0) return '';
    return this.doc.headings[tok.headingIndex]?.title ?? '';
  }

  search(query: string, options: SearchOptions = {}): SearchHit[] {
    const caseSensitive = Boolean(options.caseSensitive);
    const wholeWord = Boolean(options.wholeWord);
    const limit = options.limit ?? DEFAULT_LIMIT;
    const needle = foldText(query, caseSensitive);
    if (!needle || limit <= 0) return [];

    const total = Math.max(1, this.doc.tokens.length);
    const hidden = options.hiddenRanges ?? [];
    const isHidden = (token: number) => hidden.some((r) => token >= r.startToken && token < r.endToken);
    const raw: Omit<SearchHit, 'id'>[] = [];
    // Collect a little past the limit so the sort by position below stays honest
    const max = limit + 200;

    const ft = this.foldedText(caseSensitive);
    for (const at of findAll(ft.folded, needle, wholeWord, max)) {
      const endAt = at + needle.length - 1;
      const origStart = ft.origAt[at];
      const origEnd = ft.origAt[endAt] + 1;
      const startToken = this.tokenText.tokenAt[origStart];
      const endToken = this.tokenText.tokenAt[origEnd - 1];
      raw.push({
        kind: 'text',
        startToken,
        endToken,
        blockId: this.doc.tokens[startToken]?.blockId ?? -1,
        sectionTitle: this.sectionTitle(startToken),
        snippet: makeSnippet(ft.original, origStart, origEnd),
        ratio: startToken / total,
        hidden: isHidden(startToken),
      });
    }

    const fieldTexts = this.foldedFieldTexts(caseSensitive);
    this.fields.forEach((field, i) => {
      const fft = fieldTexts[i];
      for (const at of findAll(fft.folded, needle, wholeWord, max)) {
        const origStart = fft.origAt[at];
        const origEnd = fft.origAt[at + needle.length - 1] + 1;
        raw.push({
          kind: field.kind,
          startToken: field.token,
          endToken: field.token,
          blockId: field.blockId,
          sectionTitle: this.sectionTitle(field.token),
          snippet: makeSnippet(fft.original, origStart, origEnd),
          ratio: field.token / total,
          hidden: isHidden(field.token),
        });
      }
    });

    raw.sort((a, b) => a.startToken - b.startToken || a.endToken - b.endToken);
    return raw.slice(0, limit).map((hit, id) => ({ ...hit, id }));
  }
}

const cache = new WeakMap<NovaDocument, SearchIndex>();

/** Memoised per document. Folds case, diacritics, ligatures and hyphens. */
export function buildSearchIndex(doc: NovaDocument): SearchIndex {
  let index = cache.get(doc);
  if (!index) {
    index = new DocSearchIndex(doc);
    cache.set(doc, index);
  }
  return index;
}
