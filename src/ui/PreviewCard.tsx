import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { HoverContent } from './cards/HoverCard';

export interface PreviewInfo {
  rect: DOMRect;
  title?: string;
  body: string;
  url?: string;
  /** Figure preview (in-page links to figures) */
  imageSrc?: string;
  /** Typed content for the shared hover card (ui/cards); optional until it replaces this card */
  content?: HoverContent;
}

export function PreviewCard({
  info,
  onClose,
}: {
  info: PreviewInfo | null;
  onClose?: () => void;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  const [imageTick, setImageTick] = useState(0);

  useLayoutEffect(() => {
    if (!info) {
      setCoords(null);
      return;
    }

    const margin = 12;
    const gap = 8;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 800;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 600;
    const cardEl = cardRef.current;
    const cardW = cardEl?.offsetWidth || 320;
    const cardH = cardEl?.offsetHeight || 120;

    let left = info.rect.left;
    if (left + cardW + margin > vw) {
      left = vw - cardW - margin;
    }
    left = Math.max(margin, left);

    let top = info.rect.bottom + gap;
    if (top + cardH + margin > vh) {
      const aboveTop = info.rect.top - cardH - gap;
      top = aboveTop >= margin ? aboveTop : Math.max(margin, vh - cardH - margin);
    }

    setCoords({ left: Math.round(left), top: Math.round(top) });
  }, [info, imageTick]);

  if (!info) return null;

  const fallbackLeft = Math.max(
    12,
    Math.min(
      (typeof window !== 'undefined' ? window.innerWidth : 800) - 332,
      Math.round(info.rect.left),
    ),
  );
  const fallbackTop = Math.round(info.rect.bottom + 8);

  return (
    <div
      ref={cardRef}
      class={info.imageSrc ? 'nova-preview-card nova-preview-card--figure' : 'nova-preview-card'}
      role="tooltip"
      style={{
        left: `${coords ? coords.left : fallbackLeft}px`,
        top: `${coords ? coords.top : fallbackTop}px`,
      }}
    >
      <div class="nova-preview-header">
        {info.title && <div class="nova-preview-title">{info.title}</div>}
        {onClose && (
          <button
            type="button"
            class="nova-preview-close"
            aria-label="Close preview"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      {info.imageSrc && (
        <img
          class="nova-preview-image"
          src={info.imageSrc}
          alt=""
          loading="eager"
          onLoad={() => setImageTick((t) => t + 1)}
        />
      )}
      <div class="nova-preview-body">{info.body}</div>
      {info.url && <div class="nova-preview-url">{info.url}</div>}
    </div>
  );
}
