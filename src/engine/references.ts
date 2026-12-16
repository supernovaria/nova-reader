/**
 * Reference list lookup for citation cards.
 *
 * Finds the References / Bibliography section, reads one entry per paragraph or
 * list item, and indexes each entry by its label ("12", "vsp+17"), its position
 * ("#12", for numbered lists without printed labels) and its first author and year
 * ("abadi:2016", "abadi:2016a"). `lookupCitation` turns citation text such as
 * "[3, 7–9]" or "(Amodei et al., 2016; Ng 2000)" into the matching entries.
 */
import type { Block, NovaDocument } from '../shared/types';
import { foldText } from '../search/fold';

export interface ReferenceEntry {
  /** Printed label without brackets ("12", "VSP+17"), or the entry's position */
  label: string;
  /** The entry with its label removed */
  text: string;
  /** First token of the entry's block */
  token: number;
}

const REFERENCES_TITLE_RE =
  /^(?:[\dIVX]+\.?\s+)?(references?|bibliography|works cited|literature cited|literature|cited works|citations|sources)$/i;
const LABEL_RE = /^\s*(?:\[([^\]]{1,24})\]|\((\d{1,4})\)|(\d{1,4})[.)])\s*/;
const YEAR_RE = /\b(1[6-9]\d\d|20\d\d)([a-z])?\b/;
const MAX_RANGE_EXPANSION = 40;

function blockText(block: Block): string {
  return 'inlines' in block ? block.inlines.map((s) => s.text).join('').replace(/\s+/g, ' ').trim() : '';
}

/** Surname of the first author: the last word before the first comma, "and", "&", "et al" or full stop */
function firstSurname(text: string): string | null {
  const cut = text.search(/,|\s(?:and|&)\s|\set\.?\s*al\b|\.\s|\(|:|\s\d/);
  const segment = (cut === -1 ? text : text.slice(0, cut)).trim();
  const words = segment.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const last = words[words.length - 1];
  if (!last) return null;
  const surname = foldText(last.replace(/[^\p{L}'-]/gu, ''));
  return surname.length >= 2 ? surname : null;
}

function authorYearKeys(text: string): string[] {
  const year = text.match(YEAR_RE);
  const surname = firstSurname(text);
  if (!year || !surname) return [];
  const keys = [`${surname}:${year[1]}`];
  if (year[2]) keys.unshift(`${surname}:${year[1]}${year[2]}`);
  return keys;
}

/** Blocks of the reference list (after the last References heading) */
export function findReferenceBlocks(doc: NovaDocument): Block[] {
  const headings = doc.headings.filter((h) => REFERENCES_TITLE_RE.test(h.title.trim()));
  const heading = headings[headings.length - 1];
  if (!heading) return [];
  const next = doc.headings.find((h) => h.headingIndex > heading.headingIndex && h.level <= heading.level);
  const end = next ? next.startToken : doc.tokens.length;
  const headingBlock = doc.blocks.find((b) => b.id === heading.blockId);
  const start = headingBlock && 'endToken' in headingBlock ? headingBlock.endToken : heading.startToken;
  return doc.blocks.filter(
    (b) =>
      (b.type === 'paragraph' || b.type === 'list-item') &&
      b.startToken >= start &&
      b.startToken < end &&
      blockText(b).length >= 12,
  );
}

const cache = new WeakMap<NovaDocument, Map<string, ReferenceEntry>>();

export function buildReferenceIndex(doc: NovaDocument): Map<string, ReferenceEntry> {
  const cached = cache.get(doc);
  if (cached) return cached;
  const index = new Map<string, ReferenceEntry>();
  const add = (key: string, entry: ReferenceEntry) => {
    if (!index.has(key)) index.set(key, entry);
  };
  findReferenceBlocks(doc).forEach((block, i) => {
    if (!('startToken' in block)) return;
    const full = blockText(block);
    const m = full.match(LABEL_RE);
    const printed = m ? (m[1] ?? m[2] ?? m[3]).trim() : null;
    const text = m ? full.slice(m[0].length).trim() : full;
    const position = String(i + 1);
    const listNumber = block.type === 'list-item' && block.ordered ? String(block.index) : null;
    const entry: ReferenceEntry = { label: printed ?? listNumber ?? position, text, token: block.startToken };
    if (printed) add(foldText(printed), entry);
    if (listNumber) add(listNumber, entry);
    add(`#${position}`, entry);
    for (const key of authorYearKeys(text)) add(key, entry);
  });
  cache.set(doc, index);
  return index;
}

function expandNumbers(list: string): number[] {
  const out: number[] = [];
  for (const part of list.split(/[,;]/)) {
    const range = part.trim().match(/^(\d{1,4})\s*[-–—]\s*(\d{1,4})$/);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a <= MAX_RANGE_EXPANSION) for (let n = a; n <= b; n++) out.push(n);
      continue;
    }
    const single = part.trim().match(/^\d{1,4}$/);
    if (single) out.push(Number(single[0]));
  }
  return out;
}

/** Entries for one citation ("[3, 7–9]", "(Amodei et al., 2016; Ng 2000)", "[VSP+17]") */
export function lookupCitation(doc: NovaDocument, citeText: string): ReferenceEntry[] {
  const index = buildReferenceIndex(doc);
  if (index.size === 0) return [];
  const inner = citeText.trim().replace(/^[([{]+/, '').replace(/[)\]}.,;:]+$/, '').trim();
  const found: ReferenceEntry[] = [];
  const push = (e: ReferenceEntry | undefined) => {
    if (e && !found.includes(e)) found.push(e);
  };

  if (/^[\d\s,;–—-]+$/.test(inner)) {
    for (const n of expandNumbers(inner)) push(index.get(String(n)) ?? index.get(`#${n}`));
    return found;
  }
  for (const part of inner.split(/;/)) {
    const p = part.trim();
    if (!p) continue;
    const alpha = p.match(/^[\p{L}]{1,6}\+?\d{2}[a-z]?$/u);
    if (alpha) {
      push(index.get(foldText(p)));
      continue;
    }
    // "Amodei et al., 2016, 2017" → one key per year
    const surname = firstSurname(p.replace(/^(?:see|e\.g\.|cf\.|also|i\.e\.)\s+/i, ''));
    if (!surname) continue;
    const years = [...p.matchAll(/\b(1[6-9]\d\d|20\d\d)([a-z])?\b/g)];
    for (const y of years) push(index.get(`${surname}:${y[1]}${y[2] ?? ''}`) ?? index.get(`${surname}:${y[1]}`));
  }
  return found;
}
