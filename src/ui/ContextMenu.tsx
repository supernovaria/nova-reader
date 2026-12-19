import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { IReaderEngine, NovaDocument, ProseContextMenuRequest } from '../shared/types';
import { unreadTargetAt } from './unread-target';
import { continueAvailability } from '../shared/continue-link';

export interface ContextMenuProps {
  engine: IReaderEngine;
  request: ProseContextMenuRequest | null;
  onClose: () => void;
  onShowOnPage: (text: string) => void;
  /** Opens the "Continue on phone" card; absent where it doesn't apply (the web reader) */
  onContinueOnPhone?: () => void;
}

function sentenceRange(doc: NovaDocument, tokenIndex: number): { start: number; end: number } {
  const sentId = doc.tokens[tokenIndex]?.sentenceId ?? 0;
  const start = doc.sentenceStarts[sentId] ?? tokenIndex;
  const end =
    (sentId + 1 < doc.sentenceStarts.length ? doc.sentenceStarts[sentId + 1] : doc.tokens.length) - 1;
  return { start, end: Math.max(start, end) };
}

export function tokensToText(doc: NovaDocument, start: number, end: number): string {
  let out = '';
  for (let i = start; i <= end && i < doc.tokens.length; i++) {
    const tok = doc.tokens[i];
    if (i > start && tok.continuation === null) out += ' ';
    out += tok.raw;
  }
  return out.trim();
}

export function ContextMenu({ engine, request, onClose, onShowOnPage, onContinueOnPhone }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const doc = engine.doc.value;

  useLayoutEffect(() => {
    if (!request) {
      setPos(null);
      return;
    }
    const el = menuRef.current;
    const w = el?.offsetWidth ?? 220;
    const h = el?.offsetHeight ?? 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setPos({
      left: Math.max(8, Math.min(request.x, vw - w - 8)),
      top: Math.max(8, Math.min(request.y, vh - h - 8)),
    });
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [request]);

  if (!request || !doc) return null;

  const hasSelection = Boolean(request.selection);
  let range: { start: number; end: number } | null = null;
  if (request.selection) {
    range = { start: request.selection.startToken, end: request.selection.endToken };
  } else if (request.tokenIndex !== null) {
    range = sentenceRange(doc, request.tokenIndex);
  }
  const text = range ? tokensToText(doc, range.start, range.end) : '';
  const canShowOnPage = Boolean(text && doc.meta.url && /^https?:/i.test(doc.meta.url));
  const unit = hasSelection ? 'selection' : 'sentence';
  const lineFocus = engine.mode.value === 'prose' && !hasSelection;
  const at = request.tokenIndex ?? range?.start ?? null;
  const section = at !== null ? unreadTargetAt(engine, at) : null;
  // Left out without a web address (pasted text, files); disabled when a phone can't reach it
  const phone = onContinueOnPhone ? continueAvailability(doc) : null;
  const showPhone = phone !== null && (phone.ok || phone.kind !== 'no-url');

  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <>
      <div
        class="nova-context-backdrop"
        onPointerDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
        onWheel={onClose}
      />
      <div
        ref={menuRef}
        class="nova-context-menu"
        role="menu"
        style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { left: `${request.x}px`, top: `${request.y}px`, visibility: 'hidden' }}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          e.stopPropagation();
          const items = Array.from(
            menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
          );
          const root = menuRef.current?.getRootNode() as Document | ShadowRoot | undefined;
          const idx = items.indexOf(root?.activeElement as HTMLButtonElement);
          const next = items[(idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
          next?.focus();
        }}
      >
        <button
          type="button"
          role="menuitem"
          class="nova-context-item"
          disabled={!canShowOnPage}
          title={canShowOnPage ? undefined : 'This document has no original web page'}
          onClick={run(() => onShowOnPage(text))}
        >
          Show on original page
        </button>
        {range && (
          <button
            type="button"
            role="menuitem"
            class="nova-context-item"
            onClick={run(() =>
              engine.seekToToken(lineFocus && request.tokenIndex !== null ? request.tokenIndex : range!.start),
            )}
          >
            {lineFocus ? 'Focus this line' : `Focus this ${unit}`}
          </button>
        )}
        {range && (
          <button
            type="button"
            role="menuitem"
            class="nova-context-item"
            onClick={run(() => void engine.addHighlightRange(range!.start, range!.end))}
          >
            Highlight {unit}
          </button>
        )}
        {text && (
          <button
            type="button"
            role="menuitem"
            class="nova-context-item"
            onClick={run(() => void navigator.clipboard?.writeText(text).catch(() => undefined))}
          >
            Copy {unit}
          </button>
        )}
        {section && (
          <button
            type="button"
            role="menuitem"
            class="nova-context-item"
            title={section.title}
            onClick={run(() => engine.toggleUnread(section.key))}
          >
            {section.unread ? 'Mark as read' : 'Mark section as unread'}
          </button>
        )}
        {showPhone ? (
          <>
            <div class="nova-context-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="nova-context-item"
              disabled={!phone!.ok}
              title={phone!.ok ? 'QR code and link to this place in the web reader' : phone!.reason}
              onClick={run(() => onContinueOnPhone!())}
            >
              Continue on phone…
            </button>
          </>
        ) : null}
        <div class="nova-context-hint">Shift + right-click for the browser menu</div>
      </div>
    </>
  );
}
