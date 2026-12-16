import type { Block, DocSection, NovaDocument } from '../../shared/types';

/** First token a block covers (hr has an empty range); null when it has none. */
export function blockFirstToken(block: Block): number | null {
  if ('startToken' in block) return block.startToken;
  if ('tokenIndex' in block) return block.tokenIndex;
  return null;
}

/**
 * Which collapsed section (if any) each block belongs to, by block id. A block with no
 * token of its own (a rule) belongs wherever the block before it does.
 */
export function mapBlocksToHiddenSections(
  blocks: readonly Block[],
  hidden: readonly DocSection[],
): Map<number, DocSection> {
  const out = new Map<number, DocSection>();
  if (hidden.length === 0) return out;
  let prev: DocSection | null = null;
  for (const block of blocks) {
    const t = blockFirstToken(block);
    let sec: DocSection | null = prev;
    if (t !== null && !(block.type === 'hr' && block.startToken === block.endToken)) {
      sec = hidden.find((s) => t >= s.startToken && t < s.endToken) ?? null;
    }
    if (sec) out.set(block.id, sec);
    prev = sec;
  }
  return out;
}

/** The collapsed section containing token `t`, if any. */
export function hiddenSectionAt(hidden: readonly DocSection[], t: number): DocSection | null {
  return hidden.find((s) => t >= s.startToken && t < s.endToken) ?? null;
}

/** "48 entries" for references, "12 comments", otherwise a word count. */
export function sectionSizeLabel(doc: NovaDocument, sec: DocSection): string {
  if (sec.kind === 'references' || sec.kind === 'comments') {
    let n = 0;
    for (const b of doc.blocks) {
      if (b.type === 'heading' || !('startToken' in b) || b.type === 'hr') continue;
      if (b.startToken >= sec.startToken && b.startToken < sec.endToken) n++;
    }
    if (n > 0) return `${n.toLocaleString()} ${sec.kind === 'references' ? (n === 1 ? 'entry' : 'entries') : n === 1 ? 'comment' : 'comments'}`;
  }
  return `${sec.words.toLocaleString()} ${sec.words === 1 ? 'word' : 'words'}`;
}

/** One ruled line standing in for a collapsed back-matter section (Round A pick 12D). */
export function CollapsedSectionStub({
  doc,
  section,
  onShow,
}: {
  doc: NovaDocument;
  section: DocSection;
  onShow: (id: string) => void;
}) {
  return (
    <div class="nova-collapsed-section" data-section-id={section.id} data-section-kind={section.kind}>
      <b class="nova-collapsed-section-title">{section.title}</b>
      <span class="nova-collapsed-section-size">{sectionSizeLabel(doc, section)}</span>
      <button
        type="button"
        class="nova-collapsed-section-show"
        aria-label={`Show ${section.title}`}
        onClick={(e) => {
          e.stopPropagation();
          onShow(section.id);
        }}
      >
        Show
      </button>
    </div>
  );
}
