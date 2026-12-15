import { unzipSync } from 'fflate';
import type { FootnoteDef, RawBlock, RawIngestResult } from '../shared/types';
import { deduplicateMathElements, extractFootnotes, promoteNoscriptImages } from './dom-capture';
import { extractBlocksFromRoot } from './html-ingestor';

const MAX_SINGLE_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;

const EXT_TO_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
};

/**
 * Resolve a relative href inside an EPUB ZIP archive against a POSIX base directory.
 * Strips `#fragment` / `?query`, decodes percent-encoded segments, and normalizes `.` / `..`.
 */
export function resolveZipPath(baseDir: string, relHref: string): string {
  const withoutFrag = relHref.split('#')[0].split('?')[0].trim();
  let decoded = withoutFrag;
  try {
    decoded = decodeURIComponent(withoutFrag);
  } catch {
    decoded = withoutFrag;
  }

  const normalizedHref = decoded.replace(/\\/g, '/');
  const combined = normalizedHref.startsWith('/')
    ? normalizedHref.slice(1)
    : baseDir
      ? `${baseDir.replace(/\/+$/, '')}/${normalizedHref}`
      : normalizedHref;

  const segments: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (segments.length > 0) segments.pop();
    } else {
      segments.push(seg);
    }
  }
  return segments.join('/');
}

function getDirname(posixPath: string): string {
  const idx = posixPath.lastIndexOf('/');
  return idx === -1 ? '' : posixPath.slice(0, idx);
}

function findZipEntry(files: Record<string, Uint8Array>, targetPath: string): Uint8Array | undefined {
  const clean = targetPath.replace(/^\/+/, '');
  if (files[clean]) return files[clean];
  const lower = clean.toLowerCase();
  for (const key of Object.keys(files)) {
    if (key.toLowerCase() === lower) return files[key];
  }
  return undefined;
}

function parseXmlDocument(xml: string, parser: DOMParser): Document {
  const doc = parser.parseFromString(xml, 'application/xml');
  const hasError =
    doc.querySelector('parsererror') !== null ||
    doc.documentElement?.localName === 'parsererror';
  if (!hasError) return doc;
  return parser.parseFromString(xml, 'text/html');
}

function parseChapterDocument(xhtml: string, parser: DOMParser): Document {
  const doc = parser.parseFromString(xhtml, 'application/xhtml+xml');
  const hasError =
    doc.querySelector('parsererror') !== null ||
    doc.documentElement?.localName === 'parsererror';
  if (!hasError) return doc;
  return parser.parseFromString(xhtml, 'text/html');
}

function getXmlMetadataText(doc: Document, localName: string): string | undefined {
  const byNs = doc.getElementsByTagNameNS('*', localName)[0];
  if (byNs?.textContent?.trim()) return byNs.textContent.trim();

  const byPrefixed = doc.getElementsByTagName(`dc:${localName}`)[0];
  if (byPrefixed?.textContent?.trim()) return byPrefixed.textContent.trim();

  const byTag = doc.getElementsByTagName(localName)[0];
  if (byTag?.textContent?.trim()) return byTag.textContent.trim();

  return undefined;
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function inferImageMime(zipPath: string, manifestByHref: Map<string, string>): string {
  const fromManifest = manifestByHref.get(zipPath) ?? manifestByHref.get(zipPath.toLowerCase());
  if (fromManifest && fromManifest.startsWith('image/')) return fromManifest;

  const dotIdx = zipPath.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = zipPath.slice(dotIdx + 1).toLowerCase();
    if (EXT_TO_MIME[ext]) return EXT_TO_MIME[ext];
  }
  return 'application/octet-stream';
}

export async function ingestEpub(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<RawIngestResult> {
  const files = unzipSync(new Uint8Array(buffer));
  const decoder = new TextDecoder('utf-8');
  const parser = new DOMParser();

  const containerBytes = findZipEntry(files, 'META-INF/container.xml');
  if (!containerBytes) {
    throw new Error('Invalid EPUB: missing META-INF/container.xml');
  }

  const containerDoc = parseXmlDocument(decoder.decode(containerBytes), parser);
  const rootfileEl =
    containerDoc.getElementsByTagNameNS('*', 'rootfile')[0] ??
    containerDoc.querySelector('rootfile');
  const rawOpfPath = rootfileEl?.getAttribute('full-path')?.trim();
  if (!rawOpfPath) {
    throw new Error('Invalid EPUB: missing rootfile full-path in META-INF/container.xml');
  }

  const opfPath = resolveZipPath('', rawOpfPath);
  const opfBytes = findZipEntry(files, opfPath);
  if (!opfBytes) {
    throw new Error(`Invalid EPUB: missing OPF package at "${opfPath}"`);
  }

  const opfDir = getDirname(opfPath);
  const opfDoc = parseXmlDocument(decoder.decode(opfBytes), parser);

  const fallbackTitle = fileName.replace(/\.epub$/i, '').trim() || 'Untitled EPUB';
  const title = getXmlMetadataText(opfDoc, 'title') || fallbackTitle;
  const author = getXmlMetadataText(opfDoc, 'creator');

  const manifest = new Map<string, { href: string; mediaType: string }>();
  const manifestMimeByHref = new Map<string, string>();
  const itemEls = Array.from(opfDoc.getElementsByTagNameNS('*', 'item'));
  const fallbackItems =
    itemEls.length > 0 ? itemEls : Array.from(opfDoc.getElementsByTagName('item'));

  for (const item of fallbackItems) {
    const id = item.getAttribute('id')?.trim();
    const rawHref = item.getAttribute('href')?.trim();
    const mediaType = item.getAttribute('media-type')?.trim() || '';
    if (!id || !rawHref) continue;

    const resolvedHref = resolveZipPath(opfDir, rawHref);
    manifest.set(id, { href: resolvedHref, mediaType });
    manifestMimeByHref.set(resolvedHref, mediaType);
    manifestMimeByHref.set(resolvedHref.toLowerCase(), mediaType);
  }

  const spineIds: string[] = [];
  const itemrefEls = Array.from(opfDoc.getElementsByTagNameNS('*', 'itemref'));
  const fallbackRefs =
    itemrefEls.length > 0 ? itemrefEls : Array.from(opfDoc.getElementsByTagName('itemref'));

  for (const ref of fallbackRefs) {
    const idref = ref.getAttribute('idref')?.trim();
    if (idref) spineIds.push(idref);
  }

  if (spineIds.length === 0) {
    for (const [id, entry] of manifest.entries()) {
      if (entry.mediaType === 'application/xhtml+xml' || entry.mediaType === 'text/html') {
        spineIds.push(id);
      }
    }
  }

  const blocks: RawBlock[] = [];
  const footnotes: Record<string, FootnoteDef> = {};
  let totalEmbeddedBytes = 0;

  for (let i = 0; i < spineIds.length; i++) {
    if (i > 0 && i % 3 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    const entry = manifest.get(spineIds[i]);
    if (!entry) continue;

    const chapterBytes = findZipEntry(files, entry.href);
    if (!chapterBytes) continue;

    const chapterDir = getDirname(entry.href);
    const chapterHtml = decoder.decode(chapterBytes);
    const chapterDoc = parseChapterDocument(chapterHtml, parser);
    const chapterRoot =
      chapterDoc.body ??
      chapterDoc.querySelector('body') ??
      chapterDoc.documentElement;
    if (!chapterRoot) continue;

    deduplicateMathElements(chapterRoot, chapterDoc);
    promoteNoscriptImages(chapterRoot, chapterDoc);

    // Embed internal ZIP images as base64 data URIs within size caps
    for (const img of Array.from(chapterRoot.querySelectorAll('img'))) {
      const rawSrc = img.getAttribute('src')?.trim() || '';
      if (
        !rawSrc ||
        rawSrc.startsWith('data:') ||
        rawSrc.startsWith('http://') ||
        rawSrc.startsWith('https://') ||
        rawSrc.startsWith('blob:')
      ) {
        continue;
      }

      const imgZipPath = resolveZipPath(chapterDir, rawSrc);
      const imgBytes = findZipEntry(files, imgZipPath);
      if (!imgBytes) continue;

      if (
        imgBytes.byteLength <= MAX_SINGLE_IMAGE_BYTES &&
        totalEmbeddedBytes + imgBytes.byteLength <= MAX_TOTAL_IMAGE_BYTES
      ) {
        const mime = inferImageMime(imgZipPath, manifestMimeByHref);
        const base64 = bytesToBase64(imgBytes);
        img.setAttribute('src', `data:${mime};base64,${base64}`);
        totalEmbeddedBytes += imgBytes.byteLength;
      }
    }

    const chapterFootnotes = extractFootnotes(chapterRoot, chapterDoc, chapterRoot);
    // Remap colliding footnote IDs across chapters so earlier chapter footnotes are preserved
    const scopedFootnotes: Record<string, FootnoteDef> = {};
    for (const [id, def] of Object.entries(chapterFootnotes)) {
      const finalId = footnotes[id] ? `ch${i}-${id}` : id;
      if (finalId !== id) {
        for (const a of Array.from(chapterRoot.querySelectorAll(`a[data-nova-footnote]`))) {
          if (a.getAttribute('data-nova-footnote') === id) {
            a.setAttribute('data-nova-footnote', finalId);
          }
        }
      }
      const scopedDef: FootnoteDef = { ...def, id: finalId };
      footnotes[finalId] = scopedDef;
      scopedFootnotes[finalId] = scopedDef;
    }

    const chapterBlocks = extractBlocksFromRoot(chapterRoot, {
      footnotes: scopedFootnotes,
    });
    blocks.push(...chapterBlocks);
  }

  return {
    meta: {
      sourceType: 'epub',
      title,
      ...(author ? { author } : {}),
    },
    blocks,
    footnotes,
  };
}
