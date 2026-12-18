import type { ActionId } from '../shared/actions';
import type { IReaderEngine, LineNav, ReaderMode } from '../shared/types';
import { keymapSignal, updateSettings } from '../storage/settings-store';
import { BACK_LABELS } from '../shared/types';
import { keyFlashSeq } from './feedback/key-flash';
import { hintsVisible, KeyCaps, useKeyHintsHold, withKeys } from './feedback/key-hints';
import type { PhoneLayout } from './phone/phone-layout';
import { PhoneControls } from './phone/PhoneControls';

export interface ControlBarProps {
  engine: IReaderEngine;
  onOpenCommandPalette?: () => void;
  /** Reader mode: shown when your focus line is scrolled off screen */
  lineNav?: LineNav | null;
  /** A phone viewport: the compact row with the pull-up sheet instead of this bar */
  layout?: PhoneLayout;
  /** For the phone sheet's theme tile */
  currentlyDark?: boolean;
  onToggleTypography?: () => void;
  onToggleHighlights?: () => void;
}

const MODE_OPTIONS: ReadonlyArray<{ id: ReaderMode; action: ActionId; label: string; title: string }> = [
  { id: 'rsvp', action: 'mode.rsvp', label: 'RSVP', title: 'RSVP: one word at a time' },
  { id: 'guided', action: 'mode.guided', label: 'Guided', title: 'Guided: a paced cursor through the text' },
  { id: 'split', action: 'mode.split', label: 'Split', title: 'Split: RSVP with the text beside it' },
  {
    id: 'prose',
    action: 'mode.reader',
    label: 'Reader',
    title:
      'Reader: self-paced, with a line focus (click a line or use the arrow keys). Play resumes the paced mode you used last',
  },
];

export function ControlBar(props: ControlBarProps) {
  if (props.layout) {
    return (
      <PhoneControls
        engine={props.engine}
        layout={props.layout}
        lineNav={props.lineNav}
        currentlyDark={Boolean(props.currentlyDark)}
        onOpenCommandPalette={props.onOpenCommandPalette}
        onToggleTypography={props.onToggleTypography}
        onToggleHighlights={props.onToggleHighlights}
      />
    );
  }
  return <DesktopControlBar {...props} />;
}

function DesktopControlBar(props: ControlBarProps) {
  const { engine } = props;
  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;
  const mode = engine.mode.value;
  const effectiveWpm = engine.effectiveWpm.value;
  const targetRampActive = engine.targetRampActive.value;
  // Subscribe to keymap changes so titles and caps follow rebinding
  void keymapSignal.value;

  useKeyHintsHold();
  const showHints = hintsVisible(settings.showKeyHints);
  const modeFlash = keyFlashSeq(engine, 'mode');
  const wpmFlash = keyFlashSeq(engine, 'wpm');

  const hasDoc = Boolean(doc && doc.tokens.length > 0);
  const backStack = engine.backStack.value;
  const topBack = backStack.length > 0 ? backStack[backStack.length - 1] : null;
  const backLabel = topBack ? BACK_LABELS[topBack.reason] : 'Go back to where you were';

  const cycleChunkSize = () => {
    const next: 1 | 2 | 3 =
      settings.chunkSize === 1 ? 2 : settings.chunkSize === 2 ? 3 : 1;
    updateSettings({ chunkSize: next });
  };

  const paragraphBack: ActionId = mode === 'prose' ? 'reader.paragraphBack' : 'nav.paragraphBack';
  const paragraphForward: ActionId = mode === 'prose' ? 'reader.paragraphForward' : 'nav.paragraphForward';

  return (
    <footer class={`nova-control-bar${showHints ? ' is-hints' : ''}`}>
      <div class="nova-bar-left">
        <div class="nova-mode-switcher" role="group" aria-label="Reading mode">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            const flashed = active && modeFlash !== null;
            return (
              <button
                // A new key remounts the active pill so its one-shot flash restarts
                key={flashed ? `${opt.id}-${modeFlash}` : opt.id}
                type="button"
                class={`nova-mode-btn nova-hintable${active ? ' is-active' : ''}${flashed ? ' is-key-flash' : ''}`}
                aria-pressed={active}
                title={withKeys(opt.title, opt.action)}
                onClick={() => engine.setMode(opt.id)}
              >
                {opt.label}
                <KeyCaps id={opt.action} max={1} />
              </button>
            );
          })}
        </div>

        {/* Fixed-width slot: these buttons fade in/out without shifting the bar */}
        <div class="nova-line-nav-slot" role="group" aria-label="Navigation">
          <button
            type="button"
            class={`nova-line-nav-btn${topBack ? ' is-shown' : ''}`}
            onClick={() => engine.goBack()}
            disabled={!topBack}
            tabIndex={topBack ? 0 : -1}
            title={withKeys(backLabel, 'nav.goBack')}
            aria-label={backLabel}
          >
            {'↩'} Go back
          </button>
          <button
            type="button"
            class={`nova-line-nav-btn${props.lineNav?.dir ? ' is-shown' : ''}`}
            onClick={() => props.lineNav?.jump()}
            disabled={!props.lineNav?.dir}
            tabIndex={props.lineNav?.dir ? 0 : -1}
            title={withKeys('Back to your line', 'reader.jumpToLine')}
          >
            {props.lineNav?.dir === 'below' ? '↓' : '↑'} Your line
          </button>
        </div>
      </div>

      <div class="nova-transport" role="group" aria-label="Playback transport">
        <button
          type="button"
          class="nova-ctrl-btn nova-hintable"
          disabled={!hasDoc}
          onClick={() => engine.stepParagraph(-1)}
          aria-label="Previous paragraph"
          title={withKeys('Previous paragraph', paragraphBack)}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 20 9 12l10-8v16Z" />
            <path d="M5 19V5" />
          </svg>
          <KeyCaps id={paragraphBack} max={1} />
        </button>

        <button
          type="button"
          class="nova-ctrl-btn nova-hintable"
          disabled={!hasDoc}
          onClick={() => engine.stepWord(-1)}
          aria-label="Previous word"
          title={withKeys('Previous word', 'nav.wordBack')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <KeyCaps id="nav.wordBack" max={1} />
        </button>

        <button
          type="button"
          class="nova-ctrl-btn nova-hintable"
          disabled={!hasDoc}
          onClick={() => engine.rewindSentence()}
          aria-label="Rewind sentence"
          title={withKeys('Rewind sentence', 'nav.rewindSentence')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
          </svg>
          <KeyCaps id="nav.rewindSentence" max={1} />
        </button>

        <button
          type="button"
          class={`nova-play-btn nova-hintable${playing ? ' is-playing' : ''}`}
          disabled={!hasDoc}
          onClick={() => engine.togglePause()}
          aria-label={playing ? 'Pause' : 'Play'}
          title={
            playing
              ? withKeys('Pause', 'playback.toggle', 'playback.toggleInPlace')
              : withKeys('Play', 'playback.toggle', 'playback.toggleInPlace')
          }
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
          <KeyCaps id="playback.toggle" max={1} />
        </button>

        <button
          type="button"
          class="nova-ctrl-btn nova-hintable"
          disabled={!hasDoc}
          onClick={() => engine.stepWord(1)}
          aria-label="Next word"
          title={withKeys('Next word', 'nav.wordForward')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
          <KeyCaps id="nav.wordForward" max={1} />
        </button>

        <button
          type="button"
          class="nova-ctrl-btn nova-hintable"
          disabled={!hasDoc}
          onClick={() => engine.stepParagraph(1)}
          aria-label="Next paragraph"
          title={withKeys('Next paragraph', paragraphForward)}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m5 4 10 8-10 8V4Z" />
            <path d="M19 5v14" />
          </svg>
          <KeyCaps id={paragraphForward} max={1} />
        </button>
      </div>

      <div class="nova-pacing-cluster">
        <div class="nova-speed-stepper" role="group" aria-label="Reading speed">
          <button
            type="button"
            class="nova-ctrl-btn nova-step-btn nova-hintable"
            onClick={() => engine.adjustSpeed(-settings.wpmStep)}
            aria-label="Decrease speed"
            title={withKeys(`Slower, −${settings.wpmStep} WPM`, 'speed.slower')}
          >
            −
            <KeyCaps id="speed.slower" />
          </button>
          <span
            key={wpmFlash !== null ? `wpm-${wpmFlash}` : 'wpm'}
            class={`nova-wpm-readout${targetRampActive && settings.targetWpm > 0 ? ' is-ramping' : ''}${
              wpmFlash !== null ? ' is-key-flash' : ''
            }`}
            title={
              targetRampActive && settings.targetWpm > 0
                ? withKeys(`Ramping toward ${settings.targetWpm} WPM`, 'speed.toggleRamp')
                : 'Words per minute'
            }
          >
            {Math.round(effectiveWpm)}
            <span class="nova-wpm-unit"> WPM</span>
          </span>
          <button
            type="button"
            class="nova-ctrl-btn nova-step-btn nova-hintable"
            onClick={() => engine.adjustSpeed(settings.wpmStep)}
            aria-label="Increase speed"
            title={withKeys(`Faster, +${settings.wpmStep} WPM`, 'speed.faster')}
          >
            +
            <KeyCaps id="speed.faster" />
          </button>
        </div>

        <button
          type="button"
          class={`nova-pill-btn${settings.chunkSize > 1 ? ' is-active' : ''}`}
          onClick={cycleChunkSize}
          aria-label={`Phrase chunk size: ${settings.chunkSize} word${settings.chunkSize > 1 ? 's' : ''}`}
          title="Words per step: 1, 2 or 3"
        >
          {settings.chunkSize}w
        </button>

        <button
          type="button"
          class={`nova-pill-btn nova-hintable${settings.skipCitations ? ' is-active' : ''}`}
          aria-pressed={settings.skipCitations}
          onClick={() => engine.toggleSkipCitations()}
          aria-label="Hide citations"
          title={withKeys('Hide citations', 'toggle.citations')}
        >
          [1]
          <KeyCaps id="toggle.citations" max={1} />
        </button>

        <button
          type="button"
          class={`nova-pill-btn nova-hintable${settings.dimAsides ? ' is-active' : ''}`}
          aria-pressed={settings.dimAsides}
          onClick={() => updateSettings({ dimAsides: !settings.dimAsides })}
          aria-label="Dim asides"
          title={withKeys('Dim asides: grey out text in parentheses, quotes or dash asides', 'toggle.asides')}
        >
          ( )
          <KeyCaps id="toggle.asides" max={1} />
        </button>

        <button
          type="button"
          class={`nova-pill-btn nova-hintable${settings.ttsEnabled ? ' is-active' : ''}`}
          aria-pressed={settings.ttsEnabled}
          onClick={() => engine.toggleTts()}
          aria-label="Read aloud"
          title={withKeys('Read aloud', 'toggle.tts')}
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
          <KeyCaps id="toggle.tts" max={1} />
        </button>
      </div>
    </footer>
  );
}
