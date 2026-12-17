import * as pdfjsLib from 'pdfjs-dist/build/pdf.mjs';
import { TokenFlag, type RawBlock, type RawIngestResult } from '../shared/types';

const LINE_Y_TOLERANCE_PT = 3;
const PAGE_NUMBER_LINE_RE = /^\s*(?:page\s*)?\d+(?:\s*(?:of|\/)\s*\d+)?\s*$/i;
const END_HYPHEN_RE = /[a-z]-$/;
const START_LOWER_RE = /^[a-z]/;
const COMPOUND_PREFIXES = new Set<string>([
  'self',
  'non',
  'pre',
  'post',
  'multi',
  'co',
  're',
  'sub',
  'inter',
  'cross',
  'well',
]);

interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  height: number;
  width: number;
}

interface PdfLine {
  pageNum: number;
  pageHeight: number;
  x: number;
  y: number;
  height: number;
  text: string;
}

function computeMedian(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function joinLineItems(items: PdfTextItem[]): { text: string; height: number } {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let text = '';
  let heightWeightedSum = 0;
  let weightTotal = 0;

  let prev: PdfTextItem | null = null;
  for (const item of sorted) {
    const trimmedLen = item.str.trim().length;
    if (trimmedLen > 0) {
      heightWeightedSum += item.height * trimmedLen;
      weightTotal += trimmedLen;
    }

    if (!prev) {
      text += item.str;
    } else {
      const endsWithSpace = /\s$/.test(text);
      const startsWithSpace = /^\s/.test(item.str);
      if (endsWithSpace || startsWithSpace) {
        text += item.str;
      } else if (prev.width > 0) {
        const gap = item.x - (prev.x + prev.width);
        const spaceThreshold = Math.max(1, prev.height * 0.12);
        text += (gap > spaceThreshold ? ' ' : '') + item.str;
      } else {
        text += (item.x > prev.x ? ' ' : '') + item.str;
      }
    }
    prev = item;
  }

  const avgHeight =
    weightTotal > 0 ? heightWeightedSum / weightTotal : computeMedian(sorted.map((it) => it.height), 12);

  return {
    text: text.replace(/\s+/g, ' ').trim(),
    height: avgHeight,
  };
}

function extractPageLines(items: PdfTextItem[], pageNum: number, pageHeight: number): PdfLine[] {
  if (items.length === 0) return [];

  // Sort top-to-bottom (y descending in PDF coords), then left-to-right
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(b.y - a.y) > LINE_Y_TOLERANCE_PT) return b.y - a.y;
    return a.x - b.x;
  });

  const clusters: { y: number; items: PdfTextItem[] }[] = [];
  for (const item of sorted) {
    if (!item.str) continue;
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(item.y - last.y) <= LINE_Y_TOLERANCE_PT) {
      last.items.push(item);
    } else {
      clusters.push({ y: item.y, items: [item] });
    }
  }

  // Re-sort clusters strictly by y descending
  clusters.sort((a, b) => b.y - a.y);

  const lines: PdfLine[] = [];
  for (const cluster of clusters) {
    const { text, height } = joinLineItems(cluster.items);
    if (!text) continue;
    const minX = cluster.items.reduce((m, it) => Math.min(m, it.x), Infinity);
    lines.push({
      pageNum,
      pageHeight,
      x: minX === Infinity ? 0 : minX,
      y: cluster.y,
      height,
      text,
    });
  }

  return lines;
}

function normalizeMarginPattern(text: string): string {
  return text.trim().replace(/\d+/g, '#').toLowerCase();
}

function isInMargin(line: PdfLine): boolean {
  const topThreshold = line.pageHeight * 0.9;
  const bottomThreshold = line.pageHeight * 0.1;
  return line.y >= topThreshold || line.y <= bottomThreshold;
}

function stripHeadersFootersAndPageNumbers(lines: PdfLine[], numPages: number): PdfLine[] {
  const patternPages = new Map<string, Set<number>>();

  for (const line of lines) {
    if (!isInMargin(line)) continue;
    const norm = normalizeMarginPattern(line.text);
    if (!norm) continue;
    let pages = patternPages.get(norm);
    if (!pages) {
      pages = new Set<number>();
      patternPages.set(norm, pages);
    }
    pages.add(line.pageNum);
  }

  const repeatedPatterns = new Set<string>();
  for (const [pattern, pages] of patternPages.entries()) {
    const count = pages.size;
    if (count >= 3 || (numPages >= 4 && count >= numPages * 0.5)) {
      repeatedPatterns.add(pattern);
    }
  }

  return lines.filter((line) => {
    if (!isInMargin(line)) return true;
    if (PAGE_NUMBER_LINE_RE.test(line.text)) return false;
    const norm = normalizeMarginPattern(line.text);
    if (repeatedPatterns.has(norm)) return false;
    return true;
  });
}

function joinParagraphLines(accText: string, nextText: string): string {
  if (!accText) return nextText;
  if (END_HYPHEN_RE.test(accText) && START_LOWER_RE.test(nextText)) {
    const prefixMatch = accText.match(/([a-zA-Z]+)-$/);
    if (prefixMatch && COMPOUND_PREFIXES.has(prefixMatch[1].toLowerCase())) {
      return `${accText}${nextText}`;
    }
    return `${accText.slice(0, -1)}${nextText}`;
  }
  return `${accText} ${nextText}`;
}

export async function ingestPdf(buffer: ArrayBuffer, fileName: string): Promise<RawIngestResult> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer).slice(),
    verbosity: 0,
    // Text only: no font programs to compile, and the web build's CSP (script-src 'self') forbids eval
    isEvalSupported: false,
  });

  const pdfDoc = await loadingTask.promise;
  const allLines: PdfLine[] = [];

  try {
    const numPages = pdfDoc.numPages;
    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const rawItems: PdfTextItem[] = [];
      let maxY = 0;

      for (const rawItem of textContent.items) {
        if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
        const t = Array.isArray(rawItem.transform) ? rawItem.transform : [12, 0, 0, 12, 0, 0];
        const x = Number(t[4] ?? 0);
        const y = Number(t[5] ?? 0);
        const hRaw =
          typeof rawItem.height === 'number' && rawItem.height > 0
            ? rawItem.height
            : Math.hypot(Number(t[2] ?? 0), Number(t[3] ?? 0)) || Math.abs(Number(t[0] ?? 12)) || 12;
        const width = typeof rawItem.width === 'number' && rawItem.width > 0 ? rawItem.width : 0;
        if (y > maxY) maxY = y;
        rawItems.push({ str: rawItem.str, x, y, height: hRaw, width });
      }

      const viewport = typeof page.getViewport === 'function' ? page.getViewport({ scale: 1 }) : null;
      const pageHeight = viewport && viewport.height > 0 ? viewport.height : Math.max(792, maxY + 36);
      allLines.push(...extractPageLines(rawItems, pageNum, pageHeight));
    }

    const cleanedLines = stripHeadersFootersAndPageNumbers(allLines, pdfDoc.numPages);
    const bodyHeight = computeMedian(
      cleanedLines.map((l) => l.height),
      12,
    );

    const samePageGaps: number[] = [];
    for (let i = 1; i < cleanedLines.length; i++) {
      const prev = cleanedLines[i - 1];
      const curr = cleanedLines[i];
      if (
        curr.pageNum === prev.pageNum &&
        prev.height < bodyHeight * 1.22 &&
        curr.height < bodyHeight * 1.22
      ) {
        const gap = prev.y - curr.y;
        if (gap > 0) samePageGaps.push(gap);
      }
    }
    const medianGap = computeMedian(samePageGaps, bodyHeight * 1.3);

    const blocks: RawBlock[] = [];
    let accPara = '';
    let prevLine: PdfLine | null = null;

    const flushParagraph = () => {
      const trimmed = accPara.trim();
      if (trimmed) {
        blocks.push({
          type: 'paragraph',
          inlines: [{ text: trimmed, flags: TokenFlag.None }],
        });
      }
      accPara = '';
    };

    for (const line of cleanedLines) {
      const words = line.text.trim().split(/\s+/);
      const isHeading = line.height >= bodyHeight * 1.22 && words.length <= 16;

      if (isHeading) {
        flushParagraph();
        const ratio = line.height / bodyHeight;
        const level: 1 | 2 | 3 = ratio >= 1.5 ? 1 : ratio >= 1.32 ? 2 : 3;
        blocks.push({
          type: 'heading',
          level,
          inlines: [{ text: line.text.trim(), flags: TokenFlag.None }],
        });
        prevLine = line;
        continue;
      }

      if (prevLine && accPara) {
        const samePage = line.pageNum === prevLine.pageNum;
        if (samePage) {
          const gap = prevLine.y - line.y;
          if (gap > 1.45 * medianGap) {
            flushParagraph();
          }
        } else {
          // Across a page break: keep paragraph if previous line appears mid-sentence
          if (/[.!?]["'”’)\]]*$/.test(accPara.trim())) {
            flushParagraph();
          }
        }
      }

      accPara = joinParagraphLines(accPara, line.text);
      prevLine = line;
    }

    flushParagraph();

    const h1 = blocks.find((b): b is Extract<RawBlock, { type: 'heading' }> => b.type === 'heading' && b.level === 1);
    const anyH = blocks.find((b): b is Extract<RawBlock, { type: 'heading' }> => b.type === 'heading');
    const headingTitle = (h1 ?? anyH)?.inlines.map((s) => s.text).join('').trim();
    const fallbackTitle = fileName.replace(/\.pdf$/i, '').trim() || 'Untitled PDF';

    return {
      meta: {
        sourceType: 'pdf',
        title: headingTitle || fallbackTitle,
      },
      blocks,
      footnotes: {},
    };
  } finally {
    await pdfDoc.destroy?.();
  }
}
