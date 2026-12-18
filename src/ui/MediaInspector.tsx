import { useEffect, useRef, useState } from 'preact/hooks';
import { safeImageUrl } from '../shared/safe-url';
import type { IReaderEngine } from '../shared/types';
import { clampPan, doubleTapTransform, FITTED, pinchTransform, zoomAt, type Point, type ZoomState } from './media-zoom';

/** Two taps this close in time and space make a double tap */
const DOUBLE_TAP_MS = 320;
const DOUBLE_TAP_PX = 30;
/** A touch that travels less than this is a tap, not a pan */
const TAP_SLOP_PX = 10;

export function MediaInspector({ engine }: { engine: IReaderEngine }) {
  const block = engine.activeMediaBlock.value;

  const [view, setView] = useState<ZoomState>(FITTED);
  const [copied, setCopied] = useState(false);
  const viewRef = useRef<ZoomState>(FITTED);
  viewRef.current = view;
  const viewportRef = useRef<HTMLDivElement>(null);

  /** Active pointers on the image (client coordinates) */
  const pointersRef = useRef(new Map<number, { x: number; y: number; type: string }>());
  /** The gesture in progress: one-pointer pan or two-pointer pinch, from its start state */
  const gestureRef = useRef<
    | { kind: 'pan'; start: ZoomState; from: Point; moved: boolean }
    | { kind: 'pinch'; start: ZoomState; mid: Point; dist: number }
    | null
  >(null);
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  /** The last press was a finger: the browser's own dblclick after a double tap is ignored */
  const lastPointerTypeRef = useRef('mouse');

  useEffect(() => {
    setView(FITTED);
    setCopied(false);
    pointersRef.current.clear();
    gestureRef.current = null;
    lastTapRef.current = null;
  }, [block]);

  if (!block) return null;

  const zoom = view.zoom;
  const pan = view.pan;

  /** Viewport size and a client point relative to the viewport centre */
  const geometry = () => {
    const el = viewportRef.current;
    const r = el?.getBoundingClientRect();
    const width = r?.width || 1;
    const height = r?.height || 1;
    const cx = (r?.left ?? 0) + width / 2;
    const cy = (r?.top ?? 0) + height / 2;
    return { size: { width, height }, rel: (x: number, y: number): Point => ({ x: x - cx, y: y - cy }) };
  };

  const resetZoom = () => setView(FITTED);

  const stepZoom = (delta: number) => {
    const { size } = geometry();
    const cur = viewRef.current;
    setView(zoomAt(cur, Number((cur.zoom + delta).toFixed(2)), { x: 0, y: 0 }, size));
  };

  const handleImageWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.ctrlKey ? -e.deltaY * 0.015 : -e.deltaY * 0.004;
    const step = factor !== 0 ? factor : e.deltaY < 0 ? 0.25 : -0.25;
    const { size, rel } = geometry();
    const cur = viewRef.current;
    setView(zoomAt(cur, Number((cur.zoom + step).toFixed(2)), rel(e.clientX, e.clientY), size));
  };

  /** Start a pan with one pointer or a pinch with two, from the current view */
  const beginGesture = () => {
    const pts = [...pointersRef.current.values()];
    const { rel } = geometry();
    if (pts.length >= 2) {
      const [a, b] = pts;
      gestureRef.current = {
        kind: 'pinch',
        start: viewRef.current,
        mid: rel((a.x + b.x) / 2, (a.y + b.y) / 2),
        dist: Math.hypot(a.x - b.x, a.y - b.y),
      };
    } else if (pts.length === 1) {
      gestureRef.current = { kind: 'pan', start: viewRef.current, from: { x: pts[0].x, y: pts[0].y }, moved: false };
    } else {
      gestureRef.current = null;
    }
  };

  const handlePointerDown = (e: PointerEvent) => {
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // A mouse only drags a zoomed image; fingers can always pinch
    if (e.pointerType === 'mouse' && viewRef.current.zoom <= 1) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    beginGesture();
  };

  const handlePointerMove = (e: PointerEvent) => {
    const p = pointersRef.current.get(e.pointerId);
    const g = gestureRef.current;
    if (!p || !g) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const { size, rel } = geometry();
    if (g.kind === 'pinch') {
      const [a, b] = [...pointersRef.current.values()];
      if (!a || !b) return;
      setView(
        pinchTransform(g.start, g.mid, g.dist, rel((a.x + b.x) / 2, (a.y + b.y) / 2), Math.hypot(a.x - b.x, a.y - b.y), size),
      );
      return;
    }
    const dx = e.clientX - g.from.x;
    const dy = e.clientY - g.from.y;
    if (!g.moved && Math.hypot(dx, dy) < TAP_SLOP_PX && e.pointerType !== 'mouse') return;
    g.moved = true;
    if (g.start.zoom <= 1) return;
    setView({
      zoom: g.start.zoom,
      pan: clampPan({ x: g.start.pan.x + dx, y: g.start.pan.y + dy }, g.start.zoom, size),
    });
  };

  const handlePointerUp = (e: PointerEvent) => {
    const p = pointersRef.current.get(e.pointerId);
    if (!p) return;
    const g = gestureRef.current;
    pointersRef.current.delete(e.pointerId);
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
    // A finger tap (no pinch, no pan): two in quick succession toggle the zoom
    if (e.type.toLowerCase() === 'pointerup' && e.pointerType !== 'mouse' && g?.kind === 'pan' && !g.moved) {
      const now = Date.now();
      const last = lastTapRef.current;
      if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_PX) {
        lastTapRef.current = null;
        const { size, rel } = geometry();
        setView(doubleTapTransform(viewRef.current, rel(e.clientX, e.clientY), size));
      } else {
        lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
      }
    } else if (g?.kind === 'pinch') {
      lastTapRef.current = null;
    }
    // A pinch that loses a finger carries on as a pan from where it is now
    beginGesture();
  };

  const handleDblClick = (e: MouseEvent) => {
    if (lastPointerTypeRef.current !== 'mouse') return;
    const { size, rel } = geometry();
    setView(doubleTapTransform(viewRef.current, rel(e.clientX, e.clientY), size));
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
      <div class={`nova-media-card${block.type === 'figure' ? ' is-figure' : ''}`} onClick={(e) => e.stopPropagation()}>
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
                ref={viewportRef}
                class={zoom > 1 ? 'nova-media-img-viewport is-zoomed' : 'nova-media-img-viewport'}
                onWheel={handleImageWheel}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onDblClick={handleDblClick}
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
