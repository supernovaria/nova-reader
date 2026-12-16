/** One card for footnotes, citations, figures, section links and external links. */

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

/** Foundations stub: renders nothing yet (PreviewCard still shows previews). */
export function HoverCard(_props: HoverCardProps) {
  return null;
}
