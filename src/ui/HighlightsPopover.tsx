import { useEffect, useRef, useState } from 'preact/hooks';
import type { IReaderEngine } from '../shared/types';

export interface HighlightsPopoverProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document !== 'undefined') {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      const ok = document.execCommand('copy');
      return ok;
    } catch {
      return false;
    } finally {
      document.body.removeChild(ta);
    }
  }
  return false;
}

function buildDownloadFilename(title?: string): string {
  const base = (title || 'nova-highlights')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'nova-highlights'}-highlights.md`;
}

export function HighlightsPopover(props: HighlightsPopoverProps) {
  const { engine, open, onClose } = props;
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const doc = engine.doc.value;
  const highlights = engine.highlights.value;
  const hasDoc = Boolean(doc && doc.tokens.length > 0);

  const handleBookmarkSentence = async () => {
    await engine.bookmarkCurrentSentence();
  };

  const handleCopyMarkdown = async () => {
    const md = engine.exportHighlightsMarkdown();
    if (!md) return;
    const ok = await copyTextToClipboard(md);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    }
  };

  const handleDownloadMarkdown = () => {
    const md = engine.exportHighlightsMarkdown();
    if (!md) return;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildDownloadFilename(doc?.meta.title);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <div class="nova-popover-backdrop" onClick={onClose} aria-hidden="true" />
      <section
        class="nova-popover nova-highlights-popover"
        role="dialog"
        aria-label="Highlights & Bookmarks"
      >
        <header class="nova-popover-header">
          <h3 class="nova-popover-title">
            Highlights & Bookmarks{highlights.length > 0 ? ` (${highlights.length})` : ''}
          </h3>
          <button
            type="button"
            class="nova-popover-close"
            onClick={onClose}
            aria-label="Close highlights"
          >
            ×
          </button>
        </header>

        <div class="nova-highlights-actions">
          <button
            type="button"
            class="nova-action-primary"
            disabled={!hasDoc}
            onClick={() => void handleBookmarkSentence()}
          >
            Bookmark Current Sentence (B)
          </button>
          <div class="nova-export-row">
            <button
              type="button"
              class="nova-action-secondary"
              disabled={!hasDoc}
              onClick={() => void handleCopyMarkdown()}
            >
              {copied ? 'Copied!' : 'Copy as Markdown'}
            </button>
            <button
              type="button"
              class="nova-action-secondary"
              disabled={!hasDoc}
              onClick={handleDownloadMarkdown}
            >
              Download .md
            </button>
          </div>
        </div>

        <div class="nova-popover-body nova-highlights-list">
          {highlights.length === 0 ? (
            <div class="nova-highlights-empty">
              No highlights saved yet. Press <kbd>B</kbd> to bookmark the active sentence, or select text in Reader mode.
            </div>
          ) : (
            highlights.map((hl) => (
              <div
                key={hl.id}
                class="nova-highlight-card"
                role="button"
                tabIndex={0}
                onClick={() => engine.navigate(hl.startToken, 'highlight')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    engine.navigate(hl.startToken, 'highlight');
                  }
                }}
              >
                <div class="nova-highlight-meta">
                  <span class="nova-highlight-section">
                    {hl.headingTitle || 'Bookmark'}
                  </span>
                  <button
                    type="button"
                    class="nova-highlight-delete"
                    aria-label="Delete highlight"
                    title="Delete highlight"
                    onClick={(e) => {
                      e.stopPropagation();
                      void engine.removeHighlight(hl.id);
                    }}
                  >
                    ×
                  </button>
                </div>
                <p class="nova-highlight-quote">“{hl.text}”</p>
                {hl.note && <p class="nova-highlight-note">{hl.note}</p>}
              </div>
            ))
          )}
        </div>
      </section>
    </>
  );
}
