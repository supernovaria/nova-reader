/**
 * Phone chrome at the bottom: one row (mode chip, play, speed) that can be pulled up
 * into a sheet with the transport, the four modes, speed and the reading toggles.
 * Landscape adds the word / sentence buttons to the row itself (there is room).
 */
import type { JSX } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { IReaderEngine, LineNav, ReaderMode } from '../../shared/types';
import { BACK_LABELS } from '../../shared/types';
import { updateSettings } from '../../storage/settings-store';
import { keyFlashSeq } from '../feedback/key-flash';
import { settingsSheetOpen } from '../overlay-state';
import { openSearch } from '../search/search-state';
import type { PhoneLayout } from './phone-layout';
import {
  closePhoneOverlays,
  openPhoneSheet,
  phoneModeMenuOpen,
  phoneSheetOpen,
  SHEET_DRAG_SLOP,
  sheetOffset,
  sheetOpenAfterDrag,
} from './sheet';

export interface PhoneControlsProps {
  engine: IReaderEngine;
  layout: Exclude<PhoneLayout, null>;
  lineNav?: LineNav | null;
  /** The theme in use (light / dark / sepia / oled), for the theme tile */
  currentlyDark: boolean;
  onOpenCommandPalette?: () => void;
  onToggleTypography?: () => void;
  onToggleHighlights?: () => void;
}

export const PHONE_MODES: ReadonlyArray<{ id: ReaderMode; label: string; detail: string }> = [
  { id: 'rsvp', label: 'RSVP', detail: 'One word at a time' },
  { id: 'guided', label: 'Guided', detail: 'A paced cursor' },
  { id: 'split', label: 'Split', detail: 'RSVP over the text' },
  { id: 'prose', label: 'Reader', detail: 'Self-paced' },
];

export function modeLabel(mode: ReaderMode): string {
  return PHONE_MODES.find((m) => m.id === mode)?.label ?? 'RSVP';
}

const svg = (body: JSX.Element, size = 20, fill = false) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={fill ? 'currentColor' : 'none'}
    stroke={fill ? 'none' : 'currentColor'}
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {body}
  </svg>
);

const ICON = {
  play: svg(<path d="M8 5.5v13l10.5-6.5z" />, 22, true),
  pause: svg(
    <>
      <rect x="7" y="5" width="3.5" height="14" rx="1" />
      <rect x="13.5" y="5" width="3.5" height="14" rx="1" />
    </>,
    22,
    true,
  ),
  up: svg(<path d="M6 15l6-6 6 6" />, 14),
  first: svg(<path d="M6 5v14M18 6l-8 6 8 6z" />),
  prev: svg(<path d="M15 6l-6 6 6 6" />),
  rew: svg(<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4" />),
  next: svg(<path d="M9 6l6 6-6 6" />),
  last: svg(<path d="M18 5v14M6 6l8 6-8 6z" />),
  moon: svg(<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />),
  sun: svg(
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </>,
  ),
  aa: svg(<path d="M3 18l5-12 5 12M4.8 14h6.4M15 18v-5.5a2.5 2.5 0 0 1 5 0V18M15 15.5h5" />),
  bookmark: svg(<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />),
  search: svg(
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>,
  ),
  speak: svg(
    <>
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />
    </>,
  ),
  commands: svg(<path d="M5 7l5 5-5 5M12 18h7" />),
  cite: svg(<path d="M8 4H5v16h3M16 4h3v16h-3" />),
  asides: svg(<path d="M9 4c-3 3-3 13 0 16M15 4c3 3 3 13 0 16" />),
  gear: svg(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
    </>,
  ),
  more: svg(
    <>
      <circle cx="5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="19" cy="12" r="1.2" />
    </>,
  ),
};

interface DragRec {
  id: number;
  x0: number;
  y0: number;
  lastY: number;
  lastT: number;
  vy: number;
  startOpen: boolean;
  active: boolean;
  el: HTMLElement;
}

/** Pull the sheet up from the bar or push it down; a press that never moves stays a tap */
function useSheetDrag(sheetRef: { current: HTMLElement | null }) {
  const [offset, setOffset] = useState<number | null>(null);
  const recRef = useRef<DragRec | null>(null);
  const swallowRef = useRef(false);
  const heightRef = useRef(0);

  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swallowRef.current = false;
    const t = now();
    recRef.current = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      lastY: e.clientY,
      lastT: t,
      vy: 0,
      startOpen: phoneSheetOpen.value,
      active: false,
      el: e.currentTarget as HTMLElement,
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    const r = recRef.current;
    if (!r || r.id !== e.pointerId) return;
    const dy = e.clientY - r.y0;
    if (!r.active) {
      const dx = e.clientX - r.x0;
      if (Math.abs(dy) < SHEET_DRAG_SLOP) return;
      // Sideways first: not a sheet drag (the speed stepper, a swipe)
      if (Math.abs(dx) > Math.abs(dy)) {
        recRef.current = null;
        return;
      }
      r.active = true;
      phoneModeMenuOpen.value = false;
      heightRef.current = sheetRef.current?.offsetHeight || 320;
      try {
        r.el.setPointerCapture?.(e.pointerId);
      } catch {
        // Synthetic events
      }
    }
    const t = now();
    const dt = t - r.lastT;
    if (dt > 0) r.vy = 0.6 * ((e.clientY - r.lastY) / dt) + 0.4 * r.vy;
    r.lastY = e.clientY;
    r.lastT = t;
    setOffset(sheetOffset(r.startOpen, dy, heightRef.current));
  };

  const end = (e: PointerEvent, cancelled: boolean) => {
    const r = recRef.current;
    if (!r || r.id !== e.pointerId) return;
    recRef.current = null;
    if (!r.active) return;
    swallowRef.current = true;
    // A pause before lifting is not a flick
    const vy = now() - r.lastT > 90 ? 0 : r.vy;
    const open = cancelled ? r.startOpen : sheetOpenAfterDrag(r.startOpen, e.clientY - r.y0, vy, heightRef.current);
    if (open) openPhoneSheet();
    else phoneSheetOpen.value = false;
    setOffset(null);
  };

  /** The click after a drag must not press the button the drag started on */
  const onClickCapture = (e: Event) => {
    if (!swallowRef.current) return;
    swallowRef.current = false;
    e.preventDefault();
    e.stopPropagation();
  };

  return {
    offset,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (e: PointerEvent) => end(e, false),
      onPointerCancel: (e: PointerEvent) => end(e, true),
      onClickCapture,
    },
  };
}

export function PhoneControls(props: PhoneControlsProps) {
  const { engine, layout } = props;
  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;
  const mode = engine.mode.value;
  const effectiveWpm = engine.effectiveWpm.value;
  const ramping = engine.targetRampActive.value && settings.targetWpm > 0;
  const hasDoc = Boolean(doc && doc.tokens.length > 0);
  const sheetOpen = phoneSheetOpen.value;
  const menuOpen = phoneModeMenuOpen.value;
  const modeFlash = keyFlashSeq(engine, 'mode');
  const wpmFlash = keyFlashSeq(engine, 'wpm');

  const backStack = engine.backStack.value;
  const topBack = backStack.length > 0 ? backStack[backStack.length - 1] : null;
  const backLabel = topBack ? BACK_LABELS[topBack.reason] : 'Go back to where you were';
  const lineDir = props.lineNav?.dir ?? null;

  const sheetRef = useRef<HTMLDivElement>(null);
  const { offset, handlers } = useSheetDrag(sheetRef);
  const dragging = offset !== null;

  const setMode = (m: ReaderMode) => {
    engine.setMode(m);
    phoneModeMenuOpen.value = false;
  };
  /** A sheet button that opens a panel closes the sheet first */
  const thenClose = (fn: () => void) => () => {
    closePhoneOverlays();
    fn();
  };

  const playBtn = (
    <button
      type="button"
      class={`nova-play-btn nova-phone-play${playing ? ' is-playing' : ''}`}
      disabled={!hasDoc}
      onClick={() => engine.togglePause()}
      aria-label={playing ? 'Pause' : 'Play'}
    >
      {playing ? ICON.pause : ICON.play}
    </button>
  );

  const stepper = (cls: string) => (
    <div class={`nova-phone-wpm ${cls}`} role="group" aria-label="Reading speed">
      <button type="button" class="nova-phone-wpm-btn" onClick={() => engine.adjustSpeed(-settings.wpmStep)} aria-label="Slower">
        −
      </button>
      <span
        key={wpmFlash !== null ? `wpm-${wpmFlash}` : 'wpm'}
        class={`nova-phone-wpm-n${ramping ? ' is-ramping' : ''}${wpmFlash !== null ? ' is-key-flash' : ''}`}
        aria-live="polite"
      >
        {Math.round(effectiveWpm)}
        <small> wpm</small>
      </span>
      <button type="button" class="nova-phone-wpm-btn" onClick={() => engine.adjustSpeed(settings.wpmStep)} aria-label="Faster">
        +
      </button>
    </div>
  );

  const iconBtn = (label: string, icon: JSX.Element, onClick: () => void, cls = '') => (
    <button type="button" class={`nova-phone-ib${cls ? ` ${cls}` : ''}`} disabled={!hasDoc} onClick={onClick} aria-label={label} title={label}>
      {icon}
    </button>
  );

  const backBtn = (
    <button
      type="button"
      class={`nova-phone-slot${topBack ? ' is-shown' : ''}`}
      onClick={() => engine.goBack()}
      disabled={!topBack}
      tabIndex={topBack ? 0 : -1}
      aria-label={backLabel}
      title={backLabel}
    >
      {'↩'}
    </button>
  );
  const lineBtn = (
    <button
      type="button"
      class={`nova-phone-slot${lineDir ? ' is-shown' : ''}`}
      onClick={() => props.lineNav?.jump()}
      disabled={!lineDir}
      tabIndex={lineDir ? 0 : -1}
      aria-label="Back to your line"
      title="Back to your line"
    >
      {lineDir === 'below' ? '↓' : '↑'}
    </button>
  );

  const sheetStyle: JSX.CSSProperties | undefined = dragging ? { transform: `translateY(${offset}px)` } : undefined;
  const sheetHeight = sheetRef.current?.offsetHeight || 0;
  const scrimStyle: JSX.CSSProperties | undefined =
    dragging && sheetHeight > 0 ? { opacity: String(0.5 * (1 - (offset ?? 0) / sheetHeight)) } : undefined;

  const tile = (label: string, icon: JSX.Element, onClick: () => void, active = false, cls = '') => (
    <button
      type="button"
      class={`nova-phone-tile${active ? ' is-active' : ''}${cls ? ` ${cls}` : ''}`}
      aria-pressed={active ? true : undefined}
      onClick={onClick}
    >
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <>
      <footer
        class={`nova-control-bar nova-phone-bar is-${layout}`}
        data-sheet={sheetOpen ? 'open' : undefined}
        {...handlers}
      >
        <button
          type="button"
          class="nova-phone-grip"
          aria-label={sheetOpen ? 'Close more controls' : 'More controls'}
          aria-expanded={sheetOpen}
          onClick={() => (phoneSheetOpen.value ? closePhoneOverlays() : openPhoneSheet())}
        >
          <i aria-hidden="true" />
        </button>
        <div class="nova-phone-row">
          <button
            type="button"
            key={modeFlash !== null ? `chip-${modeFlash}` : 'chip'}
            class={`nova-phone-chip${menuOpen ? ' is-open' : ''}${modeFlash !== null ? ' is-key-flash' : ''}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`Mode: ${modeLabel(mode)}. Change mode`}
            onClick={() => {
              phoneSheetOpen.value = false;
              phoneModeMenuOpen.value = !phoneModeMenuOpen.value;
            }}
          >
            <span>{modeLabel(mode)}</span>
            {ICON.up}
          </button>
          {backBtn}
          <span class="nova-phone-grow" />
          {layout === 'landscape' ? iconBtn('Previous word', ICON.prev, () => engine.stepWord(-1)) : null}
          {layout === 'landscape' ? iconBtn('Back one sentence', ICON.rew, () => engine.rewindSentence()) : null}
          {playBtn}
          {layout === 'landscape' ? iconBtn('Next word', ICON.next, () => engine.stepWord(1)) : null}
          <span class="nova-phone-grow" />
          {lineBtn}
          {stepper('is-bar')}
        </div>
        {menuOpen ? (
          <>
            <div class="nova-phone-menu-catch" aria-hidden="true" onClick={() => (phoneModeMenuOpen.value = false)} />
            <div class="nova-phone-menu" role="menu" aria-label="Reading mode">
              {PHONE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={mode === m.id}
                  class={`nova-phone-menu-item${mode === m.id ? ' is-active' : ''}`}
                  onClick={() => setMode(m.id)}
                >
                  <span>{m.label}</span>
                  <small>{m.detail}</small>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </footer>

      <div
        class={`nova-phone-scrim${sheetOpen || dragging ? ' is-shown' : ''}${dragging ? ' is-dragging' : ''}`}
        style={scrimStyle}
        aria-hidden="true"
        onClick={() => closePhoneOverlays()}
      />
      <div
        ref={sheetRef}
        class={`nova-phone-sheet is-${layout}${sheetOpen ? ' is-open' : ''}${dragging ? ' is-dragging' : ''}`}
        style={sheetStyle}
        role="dialog"
        aria-modal="false"
        aria-label="More controls"
        aria-hidden={sheetOpen || dragging ? undefined : 'true'}
        {...handlers}
      >
        <button type="button" class="nova-phone-grip" aria-label="Close more controls" onClick={() => closePhoneOverlays()}>
          <i aria-hidden="true" />
        </button>
        <div class="nova-phone-sheet-body">
          <div class="nova-phone-sheet-main">
            <div class="nova-phone-transport" role="group" aria-label="Move through the text">
              {iconBtn('Previous paragraph', ICON.first, () => engine.stepParagraph(-1))}
              {iconBtn('Previous word', ICON.prev, () => engine.stepWord(-1))}
              {iconBtn('Back one sentence', ICON.rew, () => engine.rewindSentence())}
              {iconBtn('Next word', ICON.next, () => engine.stepWord(1))}
              {iconBtn('Next paragraph', ICON.last, () => engine.stepParagraph(1))}
            </div>
            <div class="nova-phone-label">Mode</div>
            <div class="nova-phone-seg" role="group" aria-label="Reading mode">
              {PHONE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  class={`nova-phone-seg-btn${mode === m.id ? ' is-active' : ''}`}
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <div class="nova-phone-label">Speed</div>
            <div class="nova-phone-speed">
              {stepper('is-sheet')}
              <button
                type="button"
                class={`nova-phone-pill${ramping ? ' is-active' : ''}`}
                aria-pressed={ramping}
                onClick={() => engine.toggleTargetRamp()}
                title={settings.targetWpm > 0 ? `Ramp toward ${settings.targetWpm} WPM` : 'Speed ramp'}
              >
                Ramp
              </button>
              <button
                type="button"
                class={`nova-phone-pill${settings.chunkSize > 1 ? ' is-active' : ''}`}
                onClick={() => updateSettings({ chunkSize: settings.chunkSize === 1 ? 2 : settings.chunkSize === 2 ? 3 : 1 })}
                aria-label={`Words per step: ${settings.chunkSize}`}
              >
                {settings.chunkSize} word{settings.chunkSize > 1 ? 's' : ''}
              </button>
            </div>
          </div>
          <div class="nova-phone-sheet-side">
            <div class="nova-phone-label">Reading</div>
            <div class="nova-phone-tiles">
              {tile(props.currentlyDark ? 'Light' : 'Dark', props.currentlyDark ? ICON.sun : ICON.moon, () =>
                updateSettings({ theme: props.currentlyDark ? 'light' : 'dark' }),
              )}
              {tile('Text', ICON.aa, thenClose(() => props.onToggleTypography?.()))}
              {tile('Bookmarks', ICON.bookmark, thenClose(() => props.onToggleHighlights?.()))}
              {tile('Search', ICON.search, thenClose(() => openSearch()))}
              {tile('Read aloud', ICON.speak, () => engine.toggleTts(), settings.ttsEnabled)}
              {tile('Hide citations', ICON.cite, () => engine.toggleSkipCitations(), settings.skipCitations)}
              {tile('Dim asides', ICON.asides, () => updateSettings({ dimAsides: !settings.dimAsides }), settings.dimAsides)}
              {tile('Settings', ICON.gear, thenClose(() => (settingsSheetOpen.value = true)))}
              {/* The command palette (Ctrl/⌘+K on a keyboard): a full-width row under the tiles */}
              {tile('Search commands', ICON.commands, thenClose(() => props.onOpenCommandPalette?.()), false, 'is-wide')}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
