import { useEffect, useRef, useState } from 'preact/hooks';
import { safeImageUrl } from '../shared/safe-url';
import type { IReaderEngine } from '../shared/types';

export function MediaInspector({ engine }: { engine: IReaderEngine }) {
  const block = engine.activeMediaBlock.value;

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [copied, setCopied] = useState(false);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  }>({ active: false, startX: 0, startY: 0, originX: 0, originY: 0 });

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setCopied(false);
    dragRef.current.active = false;
  }, [block]);

  if (!block) return null;

  const resetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const stepZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.max(1, Math.min(6, Number((prev + delta).toFixed(2))));
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  };

  const handleImageWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.ctrlKey ? -e.deltaY * 0.015 : -e.deltaY * 0.004;
    const step = factor !== 0 ? factor : e.deltaY < 0 ? 0.25 : -0.25;
    setZoom((prev) => {
      const next = Math.max(1, Math.min(6, Number((prev + step).toFixed(2))));
      if (next <= 1) {
        setPan({ x: 0, y: 0 });
      }
      return next;
    });
  };

  const handlePointerDown = (e: PointerEvent) => {
    if (zoom <= 1) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      originX: pan.x,
      originY: pan.y,
    };
  };

  const handlePointerMove = (e: PointerEvent) => {
    if (!dragRef.current.active) return;
    setPan({
      x: dragRef.current.originX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.originY + (e.clientY - dragRef.current.startY),
    });
  };

  const handlePointerUp = (e: PointerEvent) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  };

  const handleCopyCode = async (code: string) => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard write errors
    }
  };

  return (
    <div
      class="nova-media-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Media inspector"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          engine.dismissMediaCard(false);
        }
      }}
    >
      <div class="nova-media-card" onClick={(e) => e.stopPropagation()}>
        <div class="nova-media-header">
          <span class="nova-media-kind">
            {block.type === 'figure'
              ? 'Figure'
              : block.type === 'code-block'
                ? block.language || 'Code'
                : block.type === 'table'
                  ? 'Table'
                  : 'Math'}
          </span>
          <div class="nova-media-header-actions">
            {block.type === 'figure' && (
              <div class="nova-media-zoom-controls">
                <button
                  type="button"
                  class="nova-media-icon-btn"
                  aria-label="Zoom out"
                  onClick={() => stepZoom(-0.5)}
                >
                  −
                </button>
                <button
                  type="button"
                  class="nova-media-icon-btn"
                  aria-label="Reset zoom"
                  onClick={resetZoom}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  class="nova-media-icon-btn"
                  aria-label="Zoom in"
                  onClick={() => stepZoom(0.5)}
                >
                  +
                </button>
              </div>
            )}
            {block.type === 'code-block' && (
              <button
                type="button"
                class="nova-code-copy-btn"
                onClick={() => handleCopyCode(block.code)}
              >
                {copied ? 'Copied' : 'Copy code'}
              </button>
            )}
            <button
              type="button"
              class="nova-media-close-btn"
              aria-label="Close media inspector"
              onClick={() => engine.dismissMediaCard(false)}
            >
              ×
            </button>
          </div>
        </div>

        <div class="nova-media-body">
          {block.type === 'figure' && (
            <figure class="nova-media-figure">
              <div
                class={zoom > 1 ? 'nova-media-img-viewport is-zoomed' : 'nova-media-img-viewport'}
                onWheel={handleImageWheel}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onDblClick={resetZoom}
              >
                <img
                  src={safeImageUrl(block.src)}
                  alt={block.alt}
                  draggable={false}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                  }}
                  onError={() => engine.dismissMediaCard(true)}
                />
              </div>
              {(block.captionText || block.alt) && (
                <figcaption class="nova-media-caption">
                  {block.captionText || block.alt}
                </figcaption>
              )}
            </figure>
          )}

          {block.type === 'code-block' && (
            <pre class="nova-media-code-pre">
              <code>{block.code}</code>
            </pre>
          )}

          {block.type === 'table' && (
            <div class="nova-media-table-wrap">
              <table class="nova-table">
                {block.headers.length > 0 && (
                  <thead>
                    <tr>
                      {block.headers.map((h, i) => (
                        <th key={i}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx}>
                      {row.map((cell, cIdx) => (
                        <td key={cIdx}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {block.type === 'math-block' && (
            <div class="nova-media-math">
              <code>{block.tex}</code>
            </div>
          )}
        </div>

        <div class="nova-media-footer">
          <span class="nova-media-hint">Press Space or Esc to continue</span>
          <button
            type="button"
            class="nova-media-continue"
            onClick={() => engine.dismissMediaCard(true)}
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}
