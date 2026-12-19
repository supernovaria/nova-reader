/**
 * Hints that retire themselves: a quiet line explains a gesture or a nudge until it has
 * been used `HINT_RETIRE_AFTER` times on this device, then never shows again. Use counts
 * live in the per-device UI state (`hintUses`), so each phone / browser learns on its own.
 */
import { signal } from '@preact/signals';
import { readUiState, writeUiState } from '../../storage/settings-store';

export type HintId =
  /** Touch, RSVP: drag up / down on the word to change speed */
  | 'speedDrag'
  /** Touch, paused RSVP: tap the sides to step a word, drag sideways to scrub */
  | 'wordNav'
  /** Touch, playing RSVP: hold the word to peek at the words around it */
  | 'peek'
  /** Blink nudge: blink when the word fades */
  | 'blink';

export const HINT_IDS: readonly HintId[] = ['speedDrag', 'wordNav', 'peek', 'blink'];

/** A hint retires once its gesture / event has been used this many times */
export const HINT_RETIRE_AFTER = 2;

export const HINT_TEXT: Record<Exclude<HintId, 'blink'>, string> = {
  speedDrag: 'Drag up / down to change speed',
  wordNav: 'Tap the sides to step a word, drag to scrub',
  peek: 'Hold the word to see the words around it',
};

type Counts = Partial<Record<HintId, number>>;

/** null until read from storage */
const counts = signal<Counts | null>(null);
let loading: Promise<void> | null = null;

function sanitize(raw: unknown): Counts {
  const out: Counts = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const id of HINT_IDS) {
    const n = (raw as Record<string, unknown>)[id];
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) out[id] = Math.floor(n);
  }
  return out;
}

/** Read the stored counts once (later calls share the first read) */
export function loadHints(): Promise<void> {
  if (counts.value) return Promise.resolve();
  if (!loading) {
    loading = readUiState()
      .then((ui) => {
        if (counts.value) return;
        const c = sanitize(ui.hintUses);
        // v3.4.2 showed the blink hint once and stored only that it was seen: one more showing
        if (ui.blinkHintSeen === true && c.blink === undefined) c.blink = 1;
        counts.value = c;
      })
      .catch(() => {
        if (!counts.value) counts.value = {};
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

/** Uses so far, or null while not loaded (reading it subscribes a component) */
export function hintUses(id: HintId): number | null {
  const c = counts.value;
  return c ? c[id] ?? 0 : null;
}

/** Show the hint: loaded and used fewer than HINT_RETIRE_AFTER times */
export function hintActive(id: HintId): boolean {
  const n = hintUses(id);
  return n !== null && n < HINT_RETIRE_AFTER;
}

/** The gesture / event behind a hint happened once more */
export function recordHintUse(id: HintId): void {
  const apply = () => {
    const c = counts.value ?? {};
    const n = c[id] ?? 0;
    if (n >= HINT_RETIRE_AFTER) return;
    const next = { ...c, [id]: n + 1 };
    counts.value = next;
    void writeUiState({ hintUses: next });
  };
  if (counts.value) apply();
  else void loadHints().then(apply);
}

/** Tests: set the counts (null: not loaded yet) */
export function resetHintsForTests(next: Counts | null = {}): void {
  counts.value = next ? { ...next } : null;
  loading = null;
}
