import type { FlashKind } from '../../shared/actions';
import type { IReaderEngine } from '../../shared/types';

/**
 * The sequence number of the latest key-driven flash of this kind, or null. Used as a
 * `key` so the flashed element remounts and its one-shot fade animation restarts.
 * Pointer changes never flash: the pointer is already where the change happened.
 */
export function keyFlashSeq(engine: IReaderEngine, kind: FlashKind): number | null {
  const ev = engine.flash.value;
  if (!ev || ev.kind !== kind || ev.source !== 'key') return null;
  if (!engine.settings.value.keyFeedback) return null;
  return ev.seq;
}
