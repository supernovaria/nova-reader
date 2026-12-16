import type { DocSection, IReaderEngine, SectionKind } from '../../shared/types';
import { withKeys } from './key-hints';

export interface SectionCardProps {
  engine: IReaderEngine;
}

const UNIT: Record<SectionKind, string> = { references: 'words', appendix: 'words', comments: 'words' };

function readingMinutes(engine: IReaderEngine, s: DocSection): number {
  const ms = engine.getRangeDurationMs(s.startToken, s.endToken);
  const wpm = Math.max(50, engine.settings.value.wpm);
  const minutes = ms > 0 ? ms / 60000 : s.words / wpm;
  return Math.max(1, Math.round(minutes));
}

/**
 * End-of-text chooser (12A): playback stopped at the end of the main text and the
 * collapsed sections are offered as a vertical list, the next one selected. The key
 * dispatcher's card scope moves the selection (arrows), reads it (Enter / Space) and
 * closes the card (Esc); the rows work with the pointer too.
 */
export function SectionCard(props: SectionCardProps) {
  const { engine } = props;
  const prompt = engine.sectionPrompt.value;
  if (!prompt || prompt.sections.length === 0) return null;
  const n = prompt.sections.length;
  // What was just finished, kept in view while the chooser covers the page
  const done = engine.settings.value.completionReward ? engine.completion.value : null;
  const selected = Math.min(Math.max(0, prompt.selected), n - 1);

  const play = (i: number) => {
    const s = prompt.sections[i];
    if (s) engine.playSection(s.id);
  };

  return (
    <div class="nova-media-backdrop nova-section-backdrop" onClick={() => engine.dismissSectionPrompt()}>
      <div
        class="nova-media-card nova-section-card"
        role="dialog"
        aria-label="Hidden sections"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="nova-media-header">
          <span class="nova-media-kind">End of main text</span>
          <span class="nova-media-hint">
            {done && done.tier > 0 ? `${done.words.toLocaleString()} words read · ` : ''}
            {n} hidden section{n === 1 ? '' : 's'}
          </span>
        </div>
        <div class="nova-section-list" role="listbox" aria-activedescendant={`nova-section-${selected}`}>
          {prompt.sections.map((s, i) => (
            <button
              key={s.id}
              id={`nova-section-${i}`}
              type="button"
              role="option"
              aria-selected={i === selected}
              class={`nova-section-row${i === selected ? ' is-selected' : ''}`}
              onClick={() => play(i)}
              onPointerEnter={() => {
                if (i !== engine.sectionPrompt.value?.selected) {
                  engine.sectionPrompt.value = { ...prompt, selected: i };
                }
              }}
            >
              <span class="nova-section-title">{s.title}</span>
              <span class="nova-section-meta">
                {s.words.toLocaleString()} {s.words === 1 ? 'word' : UNIT[s.kind]} · {readingMinutes(engine, s)} min
              </span>
            </button>
          ))}
        </div>
        <div class="nova-media-footer">
          <span class="nova-media-hint">Enter to read · Esc back to reader</span>
          <button
            type="button"
            class="nova-media-continue"
            onClick={() => play(selected)}
            title={withKeys('Read section', 'card.confirm')}
          >
            Read section
          </button>
        </div>
      </div>
    </div>
  );
}
