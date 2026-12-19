/**
 * PWA share target (manifest `share_target`, GET `title` / `text` / `url` to index.html).
 * Android often puts the link inside `text` ("Look at this https://…"), so a URL found
 * there is used when `url` is empty, and a few put it in `title`. iOS has no share target.
 */

import { hashWithoutPlace, parsePlaceHash, type ContinuePlace } from '../shared/continue-link';

export interface SharedInput {
  /** What to read: a URL if one was shared, else the shared text */
  input: string;
  title?: string;
}

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/i;

export function parseShareParams(search: string): SharedInput | null {
  const params = new URLSearchParams(search);
  const url = params.get('url')?.trim() ?? '';
  const text = params.get('text')?.trim() ?? '';
  const title = params.get('title')?.trim() || undefined;
  if (!url && !text && !title) return null;
  if (url) return { input: url, title };
  const inText = urlIn(text);
  if (inText) return { input: inText, title };
  // Some Android apps put the link in the title field
  const inTitle = urlIn(title ?? '');
  if (inTitle) {
    const rest = title!.replace(URL_IN_TEXT, '').trim();
    return { input: inTitle, title: rest || undefined };
  }
  if (text) return { input: text, title };
  // A title alone is usually the page title of a link that got lost; nothing to read
  return null;
}

function urlIn(value: string): string | null {
  return URL_IN_TEXT.exec(value)?.[0].replace(/[.,;:!?)\]]+$/, '') ?? null;
}

/** Drop the share query from the address bar (keeps the path and any #doc=) */
export function clearShareQuery(loc: Location = location, hist: History = history): void {
  const params = new URLSearchParams(loc.search);
  if (!params.has('url') && !params.has('text') && !params.has('title')) return;
  hist.replaceState(hist.state, '', `${loc.pathname}${loc.hash}`);
}

/**
 * A "Continue on phone" place in the hash (`#at=…&q=…&w=…`, see shared/continue-link.ts):
 * read it, then drop those keys from the address bar (any `#doc=` stays). Only meaningful
 * together with a shared `?url=`.
 */
export function takeContinuePlace(loc: Location = location, hist: History = history): ContinuePlace | null {
  const place = parsePlaceHash(loc.hash);
  const rest = hashWithoutPlace(loc.hash);
  if (rest !== loc.hash) hist.replaceState(hist.state, '', `${loc.pathname}${loc.search}${rest}`);
  return place;
}
