/**
 * Zoom and pan maths for the figure viewer (MediaInspector). The image is drawn
 * centred in its viewport with `translate(pan) scale(zoom)` around its centre, so a
 * point `p` of the unscaled image (relative to the centre) appears at `pan + zoom * p`
 * relative to the viewport centre. All points here are relative to that centre.
 */
export interface Point {
  x: number;
  y: number;
}

export interface ZoomState {
  zoom: number;
  pan: Point;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
/** Zoom a double tap (or double click) goes to from the fitted view */
export const DOUBLE_TAP_ZOOM = 2.5;

export const FITTED: ZoomState = { zoom: 1, pan: { x: 0, y: 0 } };

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return MIN_ZOOM;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

/** Keep the zoomed image covering the viewport: no panning it off into empty space */
export function clampPan(pan: Point, zoom: number, size: { width: number; height: number }): Point {
  const maxX = Math.max(0, (size.width * (zoom - 1)) / 2);
  const maxY = Math.max(0, (size.height * (zoom - 1)) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, pan.x)) || 0,
    y: Math.max(-maxY, Math.min(maxY, pan.y)) || 0,
  };
}

/** Zoom to `zoom` keeping the image point under `at` where it is */
export function zoomAt(state: ZoomState, zoom: number, at: Point, size: { width: number; height: number }): ZoomState {
  const z = clampZoom(zoom);
  if (z <= MIN_ZOOM) return { zoom: MIN_ZOOM, pan: { x: 0, y: 0 } };
  const px = (at.x - state.pan.x) / state.zoom;
  const py = (at.y - state.pan.y) / state.zoom;
  return { zoom: z, pan: clampPan({ x: at.x - z * px, y: at.y - z * py }, z, size) };
}

/**
 * Two-finger pinch: the image point that was under the fingers' midpoint at the start
 * follows the midpoint, and the zoom scales with the distance between the fingers.
 */
export function pinchTransform(
  start: ZoomState,
  startMid: Point,
  startDist: number,
  mid: Point,
  dist: number,
  size: { width: number; height: number },
): ZoomState {
  const z = clampZoom(start.zoom * (startDist > 0 ? dist / startDist : 1));
  if (z <= MIN_ZOOM) return { zoom: MIN_ZOOM, pan: { x: 0, y: 0 } };
  const px = (startMid.x - start.pan.x) / start.zoom;
  const py = (startMid.y - start.pan.y) / start.zoom;
  return { zoom: z, pan: clampPan({ x: mid.x - z * px, y: mid.y - z * py }, z, size) };
}

/** Double tap: zoom in around the tapped point, or back to the fitted view when zoomed */
export function doubleTapTransform(state: ZoomState, at: Point, size: { width: number; height: number }): ZoomState {
  if (state.zoom > MIN_ZOOM) return FITTED;
  return zoomAt(state, DOUBLE_TAP_ZOOM, at, size);
}
