import type { IReaderEngine } from '../shared/types';

export interface UnreadTarget {
  /** The heading token that keys the section */
  key: number;
  title: string;
  /** Marked unread now (the action is "Mark as read") */
  unread: boolean;
}

/**
 * The section a "mark unread / read" action at `index` applies to: the marked section
 * around it when there is one (so it can be unmarked from anywhere inside, subsections
 * included), else the section under the nearest heading above it.
 */
export function unreadTargetAt(engine: IReaderEngine, index: number): UnreadTarget | null {
  const doc = engine.doc.value;
  if (!doc || doc.headings.length === 0) return null;
  const marked = engine.unreadSectionAt(index);
  const key = marked ?? [...doc.headings].reverse().find((h) => h.startToken <= index)?.startToken ?? null;
  if (key === null) return null;
  const h = doc.headings.find((x) => x.startToken === key);
  if (!h) return null;
  return { key, title: h.title, unread: marked !== null };
}
