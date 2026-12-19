/**
 * The popup's "Continue on phone" row: which reading session it hands over. Kept tiny and
 * free of the QR / link code, which loads lazily (popup-continue.tsx) so the popup's eager
 * bundle stays small.
 *
 * The document in the active tab wins: a reader tab (reader.html?doc=…) by its id, a web
 * page (in-page overlay) by its address. Otherwise the most recent reading session. The
 * place is the stored session's, which the reader saves at most 4 s behind while playing
 * and 0.4 s after any other move.
 */
import type { ReadingSession } from '../shared/types';

export interface ContinueCandidate {
  session: ReadingSession;
  /** 'active-tab': the document open in the active tab; 'recent': the last one read */
  source: 'active-tab' | 'recent';
}

export interface PickContinueOptions {
  /** The active tab's address (the popup sees it through activeTab) */
  tabUrl?: string;
  /** This extension's origin, e.g. chrome-extension://abc */
  extensionOrigin?: string;
  /** Most recent first */
  recent: readonly ReadingSession[];
  getSession: (docId: string) => Promise<ReadingSession | undefined>;
  getSessionByUrl: (url: string) => Promise<ReadingSession | undefined>;
}

/** The document id of a reader page of this extension (reader.html?doc=…), or null */
export function readerDocIdFromUrl(url: string | undefined, extensionOrigin: string | undefined): string | null {
  if (!url || !extensionOrigin) return null;
  let u: URL;
  let ext: URL;
  try {
    u = new URL(url);
    ext = new URL(extensionOrigin);
  } catch {
    return null;
  }
  // Compared by scheme and host: URL.origin is "null" for chrome-extension: outside Chrome
  if (u.protocol !== ext.protocol || u.host !== ext.host || !/\/(reader|sidepanel)\.html$/.test(u.pathname)) return null;
  return u.searchParams.get('doc') || null;
}

export async function pickContinueSession(opts: PickContinueOptions): Promise<ContinueCandidate | null> {
  const { tabUrl, extensionOrigin } = opts;
  let found: ReadingSession | undefined;
  try {
    const docId = readerDocIdFromUrl(tabUrl, extensionOrigin);
    if (docId) found = await opts.getSession(docId);
    else if (tabUrl && /^https?:/i.test(tabUrl)) found = await opts.getSessionByUrl(tabUrl);
  } catch {
    found = undefined;
  }
  if (found) return { session: found, source: 'active-tab' };
  const last = opts.recent[0];
  return last ? { session: last, source: 'recent' } : null;
}

/** The session's place as a whole percent of the document (the row shows it until the section is known) */
export function sessionPercent(session: ReadingSession): number {
  if (session.totalTokens <= 0) return 0;
  const idx = Math.max(0, Math.min(session.totalTokens - 1, session.tokenIndex));
  return Math.round((idx / session.totalTokens) * 100);
}
