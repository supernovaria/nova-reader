import { marked, type Token as MarkedToken, type Tokens } from 'marked';
import { safeImageUrl, safeLinkUrl } from '../shared/safe-url';
import {
  TokenFlag,
  type FootnoteDef,
  type InlineSpan,
  type RawBlock,
  type RawIngestResult,
  type SourceType,
  type TokenFlagMask,
} from '../shared/types';

const FOOTNOTE_DEF_START_RE = /^\[\^([^\s\]]+)\]:\s*(.*)$/;
const FOOTNOTE_REF_RE = /\[\^([^\s\]]+)\]/g;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

function cleanInlineMarkdownForFootnote(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFootnoteDefinitions(markdown: string): {
  cleanedText: string;
  footnotes: Record<string, FootnoteDef>;
} {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const keptLines: string[] = [];
  const footnotes: Record<string, FootnoteDef> = {};

  let fenceChar: string | null = null;
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceChar) {
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      keptLines.push(line);
      i++;
      continue;
    }

    if (!fenceChar) {
      const defMatch = line.match(FOOTNOTE_DEF_START_RE);
      if (defMatch) {
        const label = defMatch[1].trim();
        const parts: string[] = [defMatch[2].trim()];
        i++;

        while (i < lines.length) {
          const next = lines[i];
          if (/^(?: {2,}|\t)\S/.test(next)) {
            parts.push(next.trim());
            i++;
            continue;
          }
          if (next.trim() === '' && i + 1 < lines.length && /^(?: {2,}|\t)\S/.test(lines[i + 1])) {
            i++;
            continue;
          }
          break;
        }

        const id = `fn-${label}`;
        footnotes[id] = {
          id,
          label,
          text: cleanInlineMarkdownForFootnote(parts.filter(Boolean).join(' ')),
        };
        continue;
      }
    }

    keptLines.push(line);
    i++;
  }

  return { cleanedText: keptLines.join('\n'), footnotes };
}

/** Link destinations may carry character references (`java&#9;script:`); decode before the check. */
function decodeUrlEntities(href: string): string {
  return decodeBasicEntities(href)
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16) || 0xfffd))
    .replace(/&#(\d+);?/g, (_m, dec: string) => String.fromCodePoint(Number(dec) || 0xfffd))
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&colon;/gi, ':');
}

function safeUrl(href: string | undefined | null): string | undefined {
  return href ? safeLinkUrl(decodeUrlEntities(href)) : undefined;
}

function pushSpan(spans: InlineSpan[], span: InlineSpan): void {
  if (!span.text) return;
  const prev = spans.length > 0 ? spans[spans.length - 1] : null;
  if (
    prev &&
    prev.flags === span.flags &&
    prev.linkUrl === span.linkUrl &&
    prev.footnoteId === span.footnoteId
  ) {
    prev.text += span.text;
    return;
  }
  spans.push(span);
}

function emitTextWithFootnotes(
  text: string,
  flags: TokenFlagMask,
  linkUrl: string | undefined,
  spans: InlineSpan[],
): void {
  const normalized = text.replace(/\r?\n/g, ' ');
  if (!normalized) return;

  FOOTNOTE_REF_RE.lastIndex = 0;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = FOOTNOTE_REF_RE.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      pushSpan(spans, {
        text: normalized.slice(lastIdx, match.index),
        flags,
        ...(linkUrl ? { linkUrl } : {}),
      });
    }
    const label = match[1].trim();
    pushSpan(spans, {
      text: `[${label}]`,
      flags: flags | TokenFlag.Sup,
      footnoteId: `fn-${label}`,
    });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < normalized.length) {
    pushSpan(spans, {
      text: normalized.slice(lastIdx),
      flags,
      ...(linkUrl ? { linkUrl } : {}),
    });
  }
}

function decodeBasicEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function collectInlines(
  tokens: MarkedToken[] | undefined,
  flags: TokenFlagMask,
  linkUrl: string | undefined,
  out: InlineSpan[],
): void {
  if (!tokens) return;
  for (const tok of tokens) {
    switch (tok.type) {
      case 'strong': {
        const t = tok as Tokens.Strong;
        collectInlines(t.tokens, flags | TokenFlag.Bold, linkUrl, out);
        break;
      }
      case 'em': {
        const t = tok as Tokens.Em;
        collectInlines(t.tokens, flags | TokenFlag.Italic, linkUrl, out);
        break;
      }
      case 'codespan': {
        const t = tok as Tokens.Codespan;
        pushSpan(out, {
          text: decodeBasicEntities(t.text),
          flags: flags | TokenFlag.Code,
          ...(linkUrl ? { linkUrl } : {}),
        });
        break;
      }
      case 'del': {
        const t = tok as Tokens.Del;
        collectInlines(t.tokens, flags | TokenFlag.Strike, linkUrl, out);
        break;
      }
      case 'link': {
        const t = tok as Tokens.Link;
        const url = safeUrl(t.href) ?? linkUrl;
        if (t.tokens && t.tokens.length > 0) {
          collectInlines(t.tokens, flags, url, out);
        } else {
          emitTextWithFootnotes(t.text, flags, url, out);
        }
        break;
      }
      case 'image': {
        const t = tok as Tokens.Image;
        const label = t.text?.trim() || '[image]';
        pushSpan(out, { text: label, flags, ...(linkUrl ? { linkUrl } : {}) });
        break;
      }
      case 'escape': {
        const t = tok as Tokens.Escape;
        pushSpan(out, { text: t.text, flags, ...(linkUrl ? { linkUrl } : {}) });
        break;
      }
      case 'br': {
        pushSpan(out, { text: ' ', flags, ...(linkUrl ? { linkUrl } : {}) });
        break;
      }
      case 'html': {
        const t = tok as Tokens.HTML;
        const stripped = decodeBasicEntities(t.text.replace(/<[^>]+>/g, ''));
        if (stripped) {
          emitTextWithFootnotes(stripped, flags, linkUrl, out);
        }
        break;
      }
      case 'text': {
        const t = tok as Tokens.Text;
        if (t.tokens && t.tokens.length > 0) {
          collectInlines(t.tokens, flags, linkUrl, out);
        } else {
          emitTextWithFootnotes(decodeBasicEntities(t.text), flags, linkUrl, out);
        }
        break;
      }
      default: {
        if ('tokens' in tok && Array.isArray(tok.tokens)) {
          collectInlines(tok.tokens, flags, linkUrl, out);
        } else if ('text' in tok && typeof tok.text === 'string') {
          emitTextWithFootnotes(decodeBasicEntities(tok.text), flags, linkUrl, out);
        }
        break;
      }
    }
  }
}

function inlinesToPlainText(inlines: InlineSpan[]): string {
  return inlines.map((s) => s.text).join('').replace(/\s+/g, ' ').trim();
}

function isLikelyAllCapsHeading(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const words = trimmed.split(/\s+/);
  if (words.length > 8) return false;
  if (/[.,;:!?]$/.test(trimmed)) return false;
  if (!/[A-Z]{2,}/.test(trimmed)) return false;
  return trimmed === trimmed.toUpperCase();
}

function isStandaloneImageParagraph(tok: Tokens.Paragraph): Tokens.Image | null {
  if (!tok.tokens || tok.tokens.length === 0) return null;
  let foundImg: Tokens.Image | null = null;
  for (const child of tok.tokens) {
    if (child.type === 'image') {
      if (foundImg) return null;
      foundImg = child as Tokens.Image;
    } else if (child.type === 'text' && !(child as Tokens.Text).text.trim()) {
      continue;
    } else {
      return null;
    }
  }
  return foundImg;
}

function convertParagraphToken(tok: Tokens.Paragraph, blocks: RawBlock[]): void {
  const img = isStandaloneImageParagraph(tok);
  if (img) {
    const src = safeImageUrl(decodeUrlEntities(img.href));
    if (!src) return;
    blocks.push({
      type: 'figure',
      src,
      alt: img.text || '',
      ...(img.title ? { captionText: img.title } : {}),
    });
    return;
  }

  // An image inside running text becomes its own figure between the text around it (as the
  // HTML ingestor does with an inline <img>), so RSVP and the reader show it. Linked images
  // (badges and the like) stay as their alt text.
  if (tok.tokens?.some((t) => t.type === 'image' && safeImageUrl(decodeUrlEntities((t as Tokens.Image).href)))) {
    let run: MarkedToken[] = [];
    const flushRun = () => {
      if (run.length === 0) return;
      const inlines: InlineSpan[] = [];
      collectInlines(run, TokenFlag.None, undefined, inlines);
      run = [];
      if (inlinesToPlainText(inlines)) blocks.push({ type: 'paragraph', inlines });
    };
    for (const child of tok.tokens) {
      const src = child.type === 'image' ? safeImageUrl(decodeUrlEntities((child as Tokens.Image).href)) : null;
      if (!src) {
        run.push(child);
        continue;
      }
      flushRun();
      const im = child as Tokens.Image;
      blocks.push({ type: 'figure', src, alt: im.text || '', ...(im.title ? { captionText: im.title } : {}) });
    }
    flushRun();
    return;
  }

  // Handle plain-text pasted blocks where an ALL-CAPS short line immediately
  // precedes paragraph text without a blank line.
  const hasOnlyPlainText = tok.tokens.every((t) => t.type === 'text' && (!t.tokens || t.tokens.length === 0));
  if (hasOnlyPlainText && tok.raw.includes('\n')) {
    const rawLines = tok.raw.split('\n');
    let bodyAcc: string[] = [];
    const flushBody = () => {
      if (bodyAcc.length === 0) return;
      const inlines: InlineSpan[] = [];
      emitTextWithFootnotes(decodeBasicEntities(bodyAcc.join(' ')), TokenFlag.None, undefined, inlines);
      if (inlines.length > 0 && inlinesToPlainText(inlines)) {
        blocks.push({ type: 'paragraph', inlines });
      }
      bodyAcc = [];
    };

    for (const line of rawLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (isLikelyAllCapsHeading(trimmed)) {
        flushBody();
        const inlines: InlineSpan[] = [];
        emitTextWithFootnotes(decodeBasicEntities(trimmed), TokenFlag.None, undefined, inlines);
        if (inlines.length > 0) {
          blocks.push({ type: 'heading', level: 2, inlines });
        }
      } else {
        bodyAcc.push(trimmed);
      }
    }
    flushBody();
    return;
  }

  const inlines: InlineSpan[] = [];
  collectInlines(tok.tokens, TokenFlag.None, undefined, inlines);
  const plain = inlinesToPlainText(inlines);
  if (!plain) return;

  if (hasOnlyPlainText && isLikelyAllCapsHeading(plain)) {
    blocks.push({ type: 'heading', level: 2, inlines });
    return;
  }

  blocks.push({ type: 'paragraph', inlines });
}

function convertListToken(listTok: Tokens.List, depth: number, blocks: RawBlock[]): void {
  const start = typeof listTok.start === 'number' ? listTok.start : 1;
  for (let i = 0; i < listTok.items.length; i++) {
    const item = listTok.items[i];
    const inlines: InlineSpan[] = [];
    if (item.task) {
      pushSpan(inlines, {
        text: item.checked ? '☑ ' : '☐ ',
        flags: TokenFlag.None,
      });
    }

    const nestedLists: Tokens.List[] = [];
    for (const child of item.tokens) {
      if (child.type === 'list') {
        nestedLists.push(child as Tokens.List);
      } else if (child.type === 'paragraph' || child.type === 'text') {
        const sub = (child as Tokens.Paragraph | Tokens.Text).tokens;
        if (sub && sub.length > 0) {
          if (inlines.length > 0 && !inlines[inlines.length - 1].text.endsWith(' ')) {
            pushSpan(inlines, { text: ' ', flags: TokenFlag.None });
          }
          collectInlines(sub, TokenFlag.None, undefined, inlines);
        } else if ('text' in child && typeof child.text === 'string') {
          emitTextWithFootnotes(decodeBasicEntities(child.text), TokenFlag.None, undefined, inlines);
        }
      } else if ('tokens' in child && Array.isArray(child.tokens)) {
        collectInlines(child.tokens, TokenFlag.None, undefined, inlines);
      }
    }

    if (inlinesToPlainText(inlines)) {
      blocks.push({
        type: 'list-item',
        ordered: listTok.ordered,
        index: start + i,
        depth,
        inlines,
      });
    }

    for (const nested of nestedLists) {
      convertListToken(nested, depth + 1, blocks);
    }
  }
}

function convertBlockquoteToken(tok: Tokens.Blockquote, blocks: RawBlock[]): void {
  for (const child of tok.tokens) {
    if (child.type === 'paragraph') {
      const inlines: InlineSpan[] = [];
      collectInlines((child as Tokens.Paragraph).tokens, TokenFlag.None, undefined, inlines);
      if (inlinesToPlainText(inlines)) {
        blocks.push({ type: 'blockquote', inlines });
      }
    } else if (child.type === 'blockquote') {
      convertBlockquoteToken(child as Tokens.Blockquote, blocks);
    } else if (child.type === 'list') {
      convertListToken(child as Tokens.List, 0, blocks);
    } else if ('tokens' in child && Array.isArray(child.tokens)) {
      const inlines: InlineSpan[] = [];
      collectInlines(child.tokens, TokenFlag.None, undefined, inlines);
      if (inlinesToPlainText(inlines)) {
        blocks.push({ type: 'blockquote', inlines });
      }
    }
  }
}

function tableCellText(cell: Tokens.TableCell): string {
  const inlines: InlineSpan[] = [];
  collectInlines(cell.tokens, TokenFlag.None, undefined, inlines);
  return inlinesToPlainText(inlines) || decodeBasicEntities(cell.text).trim();
}

function convertBlocks(tokens: MarkedToken[], blocks: RawBlock[]): void {
  for (const tok of tokens) {
    switch (tok.type) {
      case 'space':
      case 'def':
        break;
      case 'heading': {
        const t = tok as Tokens.Heading;
        const level = Math.min(6, Math.max(1, t.depth)) as 1 | 2 | 3 | 4 | 5 | 6;
        const inlines: InlineSpan[] = [];
        collectInlines(t.tokens, TokenFlag.None, undefined, inlines);
        if (inlinesToPlainText(inlines)) {
          blocks.push({ type: 'heading', level, inlines });
        }
        break;
      }
      case 'paragraph':
        convertParagraphToken(tok as Tokens.Paragraph, blocks);
        break;
      case 'blockquote':
        convertBlockquoteToken(tok as Tokens.Blockquote, blocks);
        break;
      case 'list':
        convertListToken(tok as Tokens.List, 0, blocks);
        break;
      case 'code': {
        const t = tok as Tokens.Code;
        blocks.push({
          type: 'code-block',
          language: (t.lang || '').trim(),
          code: t.text,
        });
        break;
      }
      case 'table': {
        const t = tok as Tokens.Table;
        blocks.push({
          type: 'table',
          headers: t.header.map(tableCellText),
          rows: t.rows.map((row) => row.map(tableCellText)),
        });
        break;
      }
      case 'hr':
        blocks.push({ type: 'hr' });
        break;
      case 'html': {
        const t = tok as Tokens.HTML;
        const imgMatch = t.text.match(/<img\b[^>]*src=["']([^"']+)["'][^>]*>/i);
        if (imgMatch) {
          const altMatch = t.text.match(/\balt=["']([^"']*)["']/i);
          const src = safeImageUrl(decodeUrlEntities(imgMatch[1]));
          if (!src) break;
          blocks.push({
            type: 'figure',
            src,
            alt: altMatch ? decodeBasicEntities(altMatch[1]) : '',
          });
          break;
        }
        const cleaned = decodeBasicEntities(
          t.text
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim(),
        );
        if (cleaned) {
          blocks.push({
            type: 'paragraph',
            inlines: [{ text: cleaned, flags: TokenFlag.None }],
          });
        }
        break;
      }
      default: {
        if ('text' in tok && typeof tok.text === 'string' && tok.text.trim()) {
          const inlines: InlineSpan[] = [];
          emitTextWithFootnotes(decodeBasicEntities(tok.text.trim()), TokenFlag.None, undefined, inlines);
          if (inlines.length > 0) {
            blocks.push({ type: 'paragraph', inlines });
          }
        }
        break;
      }
    }
  }
}

export function ingestMarkdown(
  text: string,
  opts?: { title?: string; sourceType?: SourceType; url?: string },
): RawIngestResult {
  const { cleanedText, footnotes } = extractFootnoteDefinitions(text);
  const tokens = marked.lexer(cleanedText, { gfm: true, breaks: false });
  const blocks: RawBlock[] = [];
  convertBlocks(tokens, blocks);

  let title = opts?.title?.trim() || '';
  if (!title) {
    const h1 = blocks.find((b): b is Extract<RawBlock, { type: 'heading' }> => b.type === 'heading' && b.level === 1);
    const anyH = blocks.find((b): b is Extract<RawBlock, { type: 'heading' }> => b.type === 'heading');
    const chosen = h1 ?? anyH;
    title = chosen ? inlinesToPlainText(chosen.inlines) : 'Untitled document';
  }

  return {
    meta: {
      sourceType: opts?.sourceType ?? 'markdown',
      ...(opts?.url ? { url: opts.url } : {}),
      title,
    },
    blocks,
    footnotes,
  };
}
