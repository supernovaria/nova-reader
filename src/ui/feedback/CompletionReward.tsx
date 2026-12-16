import { signal } from '@preact/signals';
import { createPortal } from 'preact/compat';
import type { IReaderEngine } from '../../shared/types';
import { summarizeStats, useReadingStats } from './reading-stats';

/** The Reader stage's slot after the last paragraph (null when no full-size text stage) */
export const proseEndSlot = signal<HTMLElement | null>(null);

export interface CompletionRewardProps {
  engine: IReaderEngine;
  /**
   * Optional celebration on finishing, scaled 0..1 by the words read this sitting.
   * Its look is still being chosen; the default does nothing.
   */
  celebrate?: (intensity: number) => void;
}

/** Words at which the celebration reaches full strength */
const FULL_CELEBRATION_WORDS = 6000;

export function celebrationIntensity(words: number): number {
  if (!Number.isFinite(words) || words <= 0) return 0;
  return Math.min(1, Math.sqrt(words / FULL_CELEBRATION_WORDS));
}

function formatMinutes(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60000));
  return `${min} min`;
}

const celebratedSeqs = new WeakMap<IReaderEngine, number>();

/**
 * Finishing a text, scaled to what was read in this sitting (engine.completion.tier):
 * 1 short: the progress line glows once (drawn by TopHud)
 * 2 medium: the glow, and the sitting's numbers replace the HUD stats briefly (TopHud)
 * 3 long: a red rule draws under the text and the numbers follow as plain text (here)
 */
export function CompletionReward(props: CompletionRewardProps) {
  const { engine } = props;
  const stats = useReadingStats();
  const settings = engine.settings.value;
  const event = settings.completionReward ? engine.completion.value : null;
  if (!event || event.tier === 0) return null;

  if (props.celebrate && celebratedSeqs.get(engine) !== event.seq) {
    celebratedSeqs.set(engine, event.seq);
    props.celebrate(celebrationIntensity(event.words));
  }

  if (event.tier < 3) return null;
  const sitting = engine.sitting.value;
  const minutes = sitting.activeMs > 0 ? sitting.activeMs / 60000 : 0;
  const wpm = minutes > 0 ? Math.round(event.words / minutes) : 0;

  // In the text, after the last paragraph, when the Reader stage offers a slot
  const slotEl = proseEndSlot.value;
  const slot = slotEl?.isConnected ? slotEl : null;
  const card = (
    <div key={`done-${event.seq}`} class={`nova-completion-inline${slot ? ' is-in-text' : ''}`} role="status">
      <div class="nova-completion-inner">
      <div class="nova-completion-rule" />
      <p class="nova-completion-text">
        <b>{event.words.toLocaleString()} words</b>
        {sitting.activeMs > 0 && <> in {formatMinutes(sitting.activeMs)}</>}
        {wpm > 0 && <> at {wpm} wpm</>}.
        {settings.trackReadingStats && (
          <>
            <br />
            Today <b>{Math.max(summarizeStats(stats).today, event.words).toLocaleString()}</b> words.
          </>
        )}
      </p>
      <button
        type="button"
        class="nova-completion-close"
        aria-label="Dismiss"
        onClick={() => {
          engine.completion.value = null;
        }}
      >
        ×
      </button>
      </div>
    </div>
  );
  return slot ? createPortal(card, slot) : card;
}
