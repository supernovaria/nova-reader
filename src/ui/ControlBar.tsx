import type { IReaderEngine, LineNav, ReaderMode } from '../shared/types';
import { updateSettings } from '../storage/settings-store';

export interface ControlBarProps {
  engine: IReaderEngine;
  onOpenCommandPalette?: () => void;
  /** Reader mode: shown when your focus line is scrolled off screen */
  lineNav?: LineNav | null;
}

const MODE_OPTIONS: ReadonlyArray<{ id: ReaderMode; label: string; title: string }> = [
  { id: 'rsvp', label: 'RSVP', title: 'Focus RSVP mode (1)' },
  { id: 'guided', label: 'Guided', title: 'Guided Context speed-reader (2)' },
  { id: 'split', label: 'Split', title: 'Split RSVP + live prose strip (3)' },
  { id: 'prose', label: 'Reader', title: 'Self-paced reading with a line focus: click a line or use Up/Down (Shift for paragraphs). Play resumes the paced mode you used last (Guided by default). (4)' },
];

export function ControlBar(props: ControlBarProps) {
  const { engine } = props;
  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;
  const mode = engine.mode.value;
  const effectiveWpm = engine.effectiveWpm.value;
  const targetRampActive = engine.targetRampActive.value;

  const hasDoc = Boolean(doc && doc.tokens.length > 0);

  const cycleChunkSize = () => {
    const next: 1 | 2 | 3 =
      settings.chunkSize === 1 ? 2 : settings.chunkSize === 2 ? 3 : 1;
    updateSettings({ chunkSize: next });
  };

  return (
    <footer class="nova-control-bar">
      <div class="nova-bar-left">
        <div class="nova-mode-switcher" role="group" aria-label="Reading mode">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                class={`nova-mode-btn${active ? ' is-active' : ''}`}
                aria-pressed={active}
                title={opt.title}
                onClick={() => engine.setMode(opt.id)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Fixed-width slot: these buttons fade in/out without shifting the bar */}
        <div class="nova-line-nav-slot" role="group" aria-label="Navigation">
          <button
            type="button"
            class={`nova-line-nav-btn${props.lineNav?.canGoBack ? ' is-shown' : ''}`}
            onClick={() => props.lineNav?.goBack()}
            disabled={!props.lineNav?.canGoBack}
            tabIndex={props.lineNav?.canGoBack ? 0 : -1}
            title="Go back to where you followed the link (Backspace)"
          >
            {'\u21A9'} Go back
          </button>
          <button
            type="button"
            class={`nova-line-nav-btn${props.lineNav?.dir ? ' is-shown' : ''}`}
            onClick={() => props.lineNav?.jump()}
            disabled={!props.lineNav?.dir}
            tabIndex={props.lineNav?.dir ? 0 : -1}
            title="Back to your line (')"
          >
            {props.lineNav?.dir === 'below' ? '\u2193' : '\u2191'} Your line
          </button>
        </div>
      </div>

      <div class="nova-transport" role="group" aria-label="Playback transport">
        <button
          type="button"
          class="nova-ctrl-btn"
          disabled={!hasDoc}
          onClick={() => engine.stepParagraph(-1)}
          aria-label="Previous paragraph"
          title="Previous paragraph (Up)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 20 9 12l10-8v16Z" />
            <path d="M5 19V5" />
          </svg>
        </button>

        <button
          type="button"
          class="nova-ctrl-btn"
          disabled={!hasDoc}
          onClick={() => engine.stepWord(-1)}
          aria-label="Previous word"
          title="Previous word (Left)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
        </button>

        <button
          type="button"
          class="nova-ctrl-btn"
          disabled={!hasDoc}
          onClick={() => engine.rewindSentence()}
          aria-label="Rewind sentence"
          title="Rewind sentence (R)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
        </button>

        <button
          type="button"
          class={`nova-play-btn${playing ? ' is-playing' : ''}`}
          disabled={!hasDoc}
          onClick={() => engine.togglePause()}
          aria-label={playing ? 'Pause' : 'Play'}
          title={playing ? 'Pause (Space; . pauses in place)' : 'Play (Space or .)'}
        >
          {playing ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M7 4.5v15l12-7.5-12-7.5Z" />
            </svg>
          )}
        </button>

        <button
          type="button"
          class="nova-ctrl-btn"
          disabled={!hasDoc}
          onClick={() => engine.stepWord(1)}
          aria-label="Next word"
          title="Next word (Right)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>

        <button
          type="button"
          class="nova-ctrl-btn"
          disabled={!hasDoc}
          onClick={() => engine.stepParagraph(1)}
          aria-label="Next paragraph"
          title="Next paragraph (Down)"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m5 4 10 8-10 8V4Z" />
            <path d="M19 5v14" />
          </svg>
        </button>
      </div>

      <div class="nova-pacing-cluster">
        <div class="nova-speed-stepper" role="group" aria-label="Reading speed">
          <button
            type="button"
            class="nova-ctrl-btn nova-step-btn"
            onClick={() => engine.adjustSpeed(-settings.wpmStep)}
            aria-label="Decrease speed"
            title={`Slower -${settings.wpmStep} WPM (S or ,)`}
          >
            −
          </button>
          <span
            class={`nova-wpm-readout${targetRampActive && settings.targetWpm > 0 ? ' is-ramping' : ''}`}
            title={
              targetRampActive && settings.targetWpm > 0
                ? `Ramping toward ${settings.targetWpm} WPM`
                : 'Words per minute'
            }
          >
            {Math.round(effectiveWpm)}
            <span class="nova-wpm-unit"> WPM</span>
          </span>
          <button
            type="button"
            class="nova-ctrl-btn nova-step-btn"
            onClick={() => engine.adjustSpeed(settings.wpmStep)}
            aria-label="Increase speed"
            title={`Faster +${settings.wpmStep} WPM (D or /)`}
          >
            +
          </button>
        </div>

        <button
          type="button"
          class={`nova-pill-btn${settings.chunkSize > 1 ? ' is-active' : ''}`}
          onClick={cycleChunkSize}
          aria-label={`Phrase chunk size: ${settings.chunkSize} word${settings.chunkSize > 1 ? 's' : ''}`}
          title="Cycle words per tick (1w / 2w / 3w)"
        >
          {settings.chunkSize}w
        </button>

        <button
          type="button"
          class={`nova-pill-btn${settings.skipCitations ? ' is-active' : ''}`}
          aria-pressed={settings.skipCitations}
          onClick={() => engine.toggleSkipCitations()}
          aria-label="Toggle skip citations"
          title="Skip academic citations (C)"
        >
          [1]
        </button>

        <button
          type="button"
          class={`nova-pill-btn${settings.ttsEnabled ? ' is-active' : ''}`}
          aria-pressed={settings.ttsEnabled}
          onClick={() => engine.toggleTts()}
          aria-label="Toggle read aloud TTS audio"
          title="Dual-Channel TTS Audio (V)"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            {settings.ttsEnabled ? (
              <>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </>
            ) : (
              <path d="m22 9-6 6M16 9l6 6" />
            )}
          </svg>
        </button>
      </div>
    </footer>
  );
}
