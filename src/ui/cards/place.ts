/** Where a hover card goes: below its marker, above when there is no room, always on screen. */

export interface AnchorBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CardPlacement {
  left: number;
  top: number;
  side: 'below' | 'above' | 'center';
}

export function placeCard(
  anchor: AnchorBox | null,
  cardW: number,
  cardH: number,
  viewW: number,
  viewH: number,
  margin = 12,
  gap = 8,
): CardPlacement {
  const maxLeft = Math.max(margin, viewW - cardW - margin);
  const clampLeft = (x: number) => Math.round(Math.min(Math.max(margin, x), maxLeft));
  if (!anchor) {
    return { left: clampLeft((viewW - cardW) / 2), top: Math.round(Math.max(margin, viewH * 0.18)), side: 'center' };
  }
  const left = clampLeft(anchor.left);
  const below = anchor.bottom + gap;
  if (below + cardH + margin <= viewH) return { left, top: Math.round(below), side: 'below' };
  const above = anchor.top - gap - cardH;
  if (above >= margin) return { left, top: Math.round(above), side: 'above' };
  // Neither fits: take the roomier side and let the card scroll inside (max-height in CSS)
  const roomBelow = viewH - anchor.bottom;
  if (roomBelow >= anchor.top) {
    return { left, top: Math.round(Math.min(below, Math.max(margin, viewH - cardH - margin))), side: 'below' };
  }
  return { left, top: margin, side: 'above' };
}
