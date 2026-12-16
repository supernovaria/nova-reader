import type { ArticleHighlight, NovaDocument } from '../shared/types';

function resolveHeadingTitle(doc: NovaDocument, highlight: ArticleHighlight): string {
  if (highlight.headingTitle && highlight.headingTitle.trim().length > 0) {
    return highlight.headingTitle.trim();
  }
  const token = doc.tokens[highlight.startToken];
  if (token && token.headingIndex >= 0 && doc.headings[token.headingIndex]) {
    return doc.headings[token.headingIndex].title;
  }
  return 'Highlights';
}

function formatBlockquote(text: string): string {
  const lines = text.trim().split(/\r?\n/);
  return lines.map((line) => (line.trim().length > 0 ? `> ${line}` : '>')).join('\n');
}

/**
 * Formats ArticleHighlight[] into Obsidian-ready Markdown, sorted by startToken
 * and grouped under `## <Section Heading>`.
 */
export function exportHighlightsToMarkdown(
  doc: NovaDocument,
  highlights: ArticleHighlight[],
): string {
  const title = doc.meta.title?.trim() || 'Untitled document';
  const exportDate = new Date().toISOString().slice(0, 10);

  const lines: string[] = [`# ${title}`, ''];
  if (doc.meta.url) {
    lines.push(`- **Source:** ${doc.meta.url}`);
  }
  if (doc.meta.author) {
    lines.push(`- **Author:** ${doc.meta.author}`);
  }
  lines.push(`- **Exported:** ${exportDate}`);

  if (highlights.length === 0) {
    lines.push('', '_No highlights saved._');
    return lines.join('\n') + '\n';
  }

  const sorted = [...highlights].sort(
    (a, b) => a.startToken - b.startToken || a.endToken - b.endToken || a.createdAt - b.createdAt,
  );

  const groups = new Map<string, ArticleHighlight[]>();
  for (const hl of sorted) {
    const section = resolveHeadingTitle(doc, hl);
    const bucket = groups.get(section);
    if (bucket) {
      bucket.push(hl);
    } else {
      groups.set(section, [hl]);
    }
  }

  for (const [section, items] of groups.entries()) {
    lines.push('', `## ${section}`);
    for (const item of items) {
      lines.push('', formatBlockquote(item.text));
      if (item.note && item.note.trim().length > 0) {
        lines.push('', `*Note:* ${item.note.trim()}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}
