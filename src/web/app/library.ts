/** Numbers and text for the start screen's library: progress, time left, the stopped-at line */
import { findBackSections } from '../../engine/sections';
import type { NovaDocument, ReadingSession, Token } from '../../shared/types';

export function sourceLabel(session: Pick<ReadingSession, 'url'>): string {
  if (!session.url) return 'Pasted or opened file';
  try {
    const u = new URL(session.url);
    const host = u.hostname.replace(/^www\./, '');
    const arxiv = /^\/(?:abs|pdf|html)\/([^/]+?)(?:v\d+)?(?:\.pdf)?\/?$/.exec(u.pathname);
    return host === 'arxiv.org' && arxiv ? `arxiv.org · ${arxiv[1]}` : host;
  } catch {
    return session.url;
  }
}

/** "14 min left", "1 h 12 min left", "under a minute left" */
export function formatLeft(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'Finished';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'under a minute left';
  if (min < 60) return `${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min left` : `${h} h left`;
}

/** Fraction of the text a session has covered, 0..1 (sessions alone: whole text) */
export function sessionProgress(s: Pick<ReadingSession, 'tokenIndex' | 'totalTokens'>): number {
  if (!s.totalTokens) return 0;
  const p = s.tokenIndex >= s.totalTokens - 1 ? 1 : s.tokenIndex / s.totalTokens;
  return Math.min(1, Math.max(0, p));
}

export function sessionLeftMs(s: Pick<ReadingSession, 'tokenIndex' | 'totalTokens'>, wpm: number): number {
  const left = Math.max(0, s.totalTokens - 1 - s.tokenIndex);
  return (left / Math.max(1, wpm)) * 60_000;
}

export interface LeadInfo {
  /** Words before the current word in its sentence (trimmed to a few dozen) */
  before: string;
  word: string;
  after: string;
  /** The sentence was cut at the front */
  clippedStart: boolean;
  clippedEnd: boolean;
  section?: string;
  /** Progress through the main text (or the whole text), 0..1 */
  progress: number;
  leftMs: number;
  /** Where back matter (references, appendix) starts, as a share of the whole text */
  backMatterAt?: number;
  backMatterTitle?: string;
}

function joinTokens(tokens: readonly Token[]): string {
  let out = '';
  tokens.forEach((t, i) => {
    out += t.display;
    if (i < tokens.length - 1 && !t.continuation) out += ' ';
  });
  return out;
}

const MAX_BEFORE = 28;
const MAX_AFTER = 30;

export function leadInfo(doc: NovaDocument, session: Pick<ReadingSession, 'tokenIndex'>, wpm: number, mainOnly: boolean): LeadInfo {
  const n = doc.tokens.length;
  const idx = Math.min(Math.max(0, session.tokenIndex), Math.max(0, n - 1));
  const tok = doc.tokens[idx];
  const back = findBackSections(doc)[0];
  const mainEnd = mainOnly && back ? back.startToken : n;

  let before = '';
  let word = '';
  let after = '';
  let clippedStart = false;
  let clippedEnd = false;
  if (tok) {
    const sStart = doc.sentenceStarts[tok.sentenceId] ?? idx;
    const sEnd = (doc.sentenceStarts[tok.sentenceId + 1] ?? n) - 1;
    const from = Math.max(sStart, idx - MAX_BEFORE);
    const to = Math.min(sEnd, idx + MAX_AFTER);
    clippedStart = from > sStart;
    clippedEnd = to < sEnd;
    const prev = doc.tokens.slice(from, idx);
    before = joinTokens(prev) + (prev.length && !prev[prev.length - 1].continuation ? ' ' : '');
    word = tok.display;
    const next = doc.tokens.slice(idx + 1, to + 1);
    after = (next.length && !tok.continuation ? ' ' : '') + joinTokens(next);
  }

  const section = tok && tok.headingIndex >= 0 ? doc.headings[tok.headingIndex]?.title : undefined;
  const progress = idx >= mainEnd - 1 ? 1 : mainEnd > 0 ? idx / mainEnd : 0;
  const leftMs = (Math.max(0, mainEnd - 1 - idx) / Math.max(1, wpm)) * 60_000;
  return {
    before,
    word,
    after,
    clippedStart,
    clippedEnd,
    section,
    progress: Math.min(1, Math.max(0, progress)),
    leftMs,
    ...(back && !mainOnly ? { backMatterAt: back.startToken / n, backMatterTitle: back.title } : {}),
  };
}
