/** One card for footnotes, citations, figures, section links and external links. */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { safeImageUrl, safeLinkUrl } from '../../shared/safe-url';
import { placeCard } from './place';

export type HoverContent =
  | { kind: 'footnote'; label: string; text: string }
  | { kind: 'citation'; entries: { label: string; text: string; token?: number }[] }
  | { kind: 'figure'; src: string; caption: string; blockId: number }
  | { kind: 'section'; title: string; excerpt: string; blockId: number }
  | { kind: 'link'; url: string };

export interface HoverCardProps {
  id: string;
  /** Rect of the marker the card belongs to (viewport coordinates) */
  anchor: DOMRect | null;
  content: HoverContent | null;
  via: 'hover' | 'focus' | 'key';
  pinned?: boolean;
  maxWidth?: number;
  onClose(reason: 'escape' | 'leave' | 'scroll' | 'outside'): void;
  /** "Go to": the card's target (figure, section, reference entry) */
  onOpenTarget?(content: HoverContent): void;
}

/** Citation entries shown before "+ n more" */
const MAX_ENTRIES = 4;

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || url;
  } catch {
    return 'Link';
  }
}

function titleOf(content: HoverContent): string {
  switch (content.kind) {
    case 'footnote':
      return `Footnote ${content.label}`;
    case 'citation': {
      const found = content.entries.filter((e) => e.token !== undefined).length;
      if (found === 0) return 'Citation';
      return found > 1 ? `${found} references` : 'Reference';
    }
    case 'figure': {
      const m = content.caption.match(/^(Figure|Fig\.?|Table)\s*[\dA-Z.]+/i);
      return m ? m[0].replace(/[.:]$/, '') : 'Figure';
    }
    case 'section':
      return content.title ? (content.title.length > 60 ? `${content.title.slice(0, 59)}…` : content.title) : 'Section';
    case 'link':
      return hostOf(content.url);
  }
}

function gotoLabel(content: HoverContent): string | null {
  if (content.kind === 'citation') return content.entries.some((e) => e.token !== undefined) ? 'Go to reference' : null;
  if (content.kind === 'figure') return 'Go to figure';
  if (content.kind === 'section') return 'Go to';
  return null;
}

function Body({ content, onImageLoad }: { content: HoverContent; onImageLoad: () => void }) {
  switch (content.kind) {
    case 'footnote':
      return <div class="nova-hover-card-text">{content.text}</div>;
    case 'citation': {
      const shown = content.entries.slice(0, MAX_ENTRIES);
      const rest = content.entries.length - shown.length;
      const missing = content.entries.every((e) => e.token === undefined);
      return (
        <div class="nova-hover-card-entries">
          {shown.map((e, i) => (
            <div class="nova-hover-card-entry" key={i}>
              {e.label && <span class="nova-hover-card-label">[{e.label}]</span>} {e.text}
            </div>
          ))}
          {rest > 0 && <div class="nova-hover-card-more">+ {rest} more</div>}
          {missing && <div class="nova-hover-card-note">Not found in this document’s reference list</div>}
        </div>
      );
    }
    case 'figure':
      return (
        <>
          <img class="nova-hover-card-image" src={safeImageUrl(content.src)} alt="" loading="eager" onLoad={onImageLoad} />
          {content.caption && <div class="nova-hover-card-text">{content.caption}</div>}
        </>
      );
    case 'section':
      return content.excerpt ? <div class="nova-hover-card-text">{content.excerpt}</div> : null;
    case 'link':
      // A real link, so a tap on it (touch opens the card first) follows it
      return (
        <a class="nova-hover-card-url" href={safeLinkUrl(content.url)} target="_blank" rel="noopener noreferrer">
          {content.url}
        </a>
      );
  }
}

export function HoverCard(props: HoverCardProps) {
  const { id, anchor, content, via, pinned, maxWidth, onOpenTarget } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [imageTick, setImageTick] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !content) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
    const placed = placeCard(anchor, el.offsetWidth || 340, el.offsetHeight || 120, vw, vh);
    setPos({ left: placed.left, top: placed.top });
  }, [id, anchor, content, imageTick]);

  if (!content) return null;
  const go = onOpenTarget ? gotoLabel(content) : null;
  const cls = ['nova-hover-card', `nova-hover-card--${content.kind}`, pinned ? 'is-pinned' : '']
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      id={id}
      class={cls}
      role={via === 'key' || pinned ? 'dialog' : 'tooltip'}
      aria-label={titleOf(content)}
      data-via={via}
      style={{
        left: `${pos?.left ?? 0}px`,
        top: `${pos?.top ?? 0}px`,
        visibility: pos ? 'visible' : 'hidden',
        ...(maxWidth ? { maxWidth: `${maxWidth}px` } : {}),
      }}
    >
      <div class="nova-hover-card-head">
        <span class="nova-hover-card-title">{titleOf(content)}</span>
        {go && (
          <button type="button" class="nova-hover-card-goto" onClick={() => onOpenTarget?.(content)}>
            {go}
          </button>
        )}
      </div>
      <Body content={content} onImageLoad={() => setImageTick((t) => t + 1)} />
    </div>
  );
}
