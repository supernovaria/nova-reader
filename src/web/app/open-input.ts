/**
 * Turning what the user gave the start screen (a URL, pasted text / Markdown / HTML, a
 * file) into a NovaDocument. Fetched HTML is extracted on this thread (DOMParser is not
 * available in workers) and assembled here too. Loaded lazily (`lazy.ts`): it pulls in the
 * extractors, so the start screen must not import it.
 */
import { assembleDocument } from '../../ingestion/assemble';
import { ingestFileToDocument, ingestPasteToDocument } from '../../ingestion/client-ingest';
import { ingestHtml } from '../../ingestion/html-ingestor';
import type { NovaDocument, RawIngestResult } from '../../shared/types';
import { asFetchableUrl, fetchPage, type FetchedPage, type FetchPageOptions } from '../fetch/fetch-url';
import { isAcceptedFile } from './accepted-files';

export { ACCEPTED_FILES, isAcceptedFile } from './accepted-files';

/** A title for pasted text: its first Markdown heading, else its first line */
export function pastedTitle(text: string): string | undefined {
  const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(text);
  const line = heading?.[1] ?? text.split('\n').find((l) => l.trim())?.trim();
  if (!line) return undefined;
  const clean = line.replace(/[*_`[\]]/g, '').trim();
  return clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}…` : clean || undefined;
}

function fileNameFromUrl(url: string, ext: string): string {
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() ?? 'document';
    return last.toLowerCase().endsWith(ext) ? last : `${last}${ext}`;
  } catch {
    return `document${ext}`;
  }
}

export function documentFromHtml(html: string, url: string, title?: string): NovaDocument {
  // Relative URLs resolve against `url` inside ingestHtml (no <base>: the CSP has base-uri 'none')
  const raw = ingestHtml(html, { url, title, sourceType: 'webpage' });
  if (raw.blocks.length === 0) throw new Error('No readable text found on that page.');
  return assembleDocument(raw);
}

export async function documentFromFetched(page: FetchedPage, title?: string): Promise<NovaDocument> {
  if (page.kind === 'html') return documentFromHtml(page.html, page.url, title);
  if (page.kind === 'pdf') {
    const doc = await ingestFileToDocument(new File([page.buffer], fileNameFromUrl(page.url, '.pdf'), { type: 'application/pdf' }));
    doc.meta.url = page.url;
    return doc;
  }
  const doc = await ingestPasteToDocument({ text: page.text, title: title ?? pastedTitle(page.text) });
  doc.meta.url = page.url;
  return doc;
}

export interface OpenResult {
  doc: NovaDocument;
  /** How a URL was fetched ('direct', 'allorigins', …); absent for text */
  route?: string;
}

/** Text from the paste field: a lone URL is fetched, anything else is read as given */
export async function openInput(input: string, opts: FetchPageOptions & { title?: string } = {}): Promise<OpenResult> {
  const url = asFetchableUrl(input);
  if (url) {
    const page = await fetchPage(url, opts);
    return { doc: await documentFromFetched(page, opts.title), route: page.route };
  }
  const text = input.trim();
  if (!text) throw new Error('Nothing to read yet.');
  const looksHtml = /^<(?:!doctype|html|body|article|div|p|h[1-6]|section)\b/i.test(text);
  const doc = await ingestPasteToDocument({
    html: looksHtml ? text : undefined,
    text,
    title: opts.title ?? pastedTitle(text),
  });
  return { doc };
}

/**
 * A saved page has no base URL: its relative images would resolve into the app's own
 * folder, where they can't exist (and each would log a 404). Drop those figures, keeping
 * the in-page link targets pointing at the same blocks.
 */
export function dropUnreachableFigures(raw: RawIngestResult, appHref: string = typeof location !== 'undefined' ? location.href : ''): void {
  const appDir = appHref ? new URL('.', appHref).href : '';
  const unreachable = (src: string) => !/^(?:https?:|data:|blob:)/i.test(src) || (appDir !== '' && src.startsWith(appDir));
  const newIndex: number[] = [];
  const kept: RawIngestResult['blocks'] = [];
  raw.blocks.forEach((b, i) => {
    newIndex[i] = kept.length;
    if (b.type === 'figure' && unreachable(b.src)) return;
    kept.push(b);
  });
  if (kept.length === raw.blocks.length) return;
  raw.blocks = kept;
  if (raw.anchors) {
    for (const [k, i] of Object.entries(raw.anchors)) raw.anchors[k] = Math.min(newIndex[i] ?? i, Math.max(0, kept.length - 1));
  }
}

export async function openFile(file: File): Promise<OpenResult> {
  if (!isAcceptedFile(file.name)) throw new Error(`Can't read "${file.name}": open HTML, Markdown, TXT, PDF or EPUB.`);
  if (/\.html?$/i.test(file.name)) {
    // A saved page: let the extractor find its title (the file name is the fallback)
    const raw = ingestHtml(await file.text(), { sourceType: 'paste' });
    if (raw.meta.title === 'Untitled article') raw.meta.title = file.name;
    dropUnreachableFigures(raw);
    if (raw.blocks.length === 0) throw new Error(`No readable text found in "${file.name}".`);
    return { doc: assembleDocument(raw) };
  }
  return { doc: await ingestFileToDocument(file) };
}
