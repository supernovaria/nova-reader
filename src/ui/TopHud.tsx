import { useEffect, useRef, useState } from 'preact/hooks';
import { formatKey, keysFor } from '../shared/keymap';
import { resolveTheme } from '../shared/settings';
import type { IReaderEngine } from '../shared/types';
import { keymapSignal, updateSettings } from '../storage/settings-store';
import { hintsVisible, KeyCaps, withKeys } from './feedback/key-hints';
import type { PhoneLayout } from './phone/phone-layout';
import { searchMarks } from './search/search-state';

export interface TopHudProps {
  engine: IReaderEngine;
  onClose?: () => void;
  onOpenCommandPalette?: () => void;
  onToggleHighlights?: () => void;
  onToggleTypography?: () => void;
  /** A phone viewport: one compact line (close, section · title, time left) */
  layout?: PhoneLayout;
}

interface HoverPreview {
  xPct: number;
  tokenIdx: number;
  headingTitle: string;
  pct: number;
  remMs: number;
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/** Compact time for the phone's top band: "45s", "7m", "1h 5m" */
export function formatShortDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.round(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function TopHud(props: TopHudProps) {
  const { engine } = props;
  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const currentIndex = engine.displayIndex.value;
  const lineIndex = engine.currentIndex.value;
  const showLineTick =
    engine.mode.value === 'prose' && engine.readingPosition.value !== null && lineIndex !== currentIndex;
  const effectiveWpm = engine.effectiveWpm.value;
  const targetRampActive = engine.targetRampActive.value;
  const activeHeadingIndex = engine.activeHeadingIndex.value;
  const highlights = engine.highlights.value;
  const remainingMs = engine.remainingMs.value;
  const progressRatio = engine.progressRatio.value;

  const [prefersDark, setPrefersDark] = useState<boolean>(getSystemPrefersDark);
  void keymapSignal.value;
  const showHints = hintsVisible(settings.showKeyHints);
  const paletteKeys = keysFor('palette.open', keymapSignal.value);

  // Finishing a text: the progress line glows once (every tier); a medium sitting also
  // shows its numbers in place of the HUD stats for a few seconds (no new element).
  const completion = settings.completionReward ? engine.completion.value : null;
  const [swapSeq, setSwapSeq] = useState<number | null>(null);
  useEffect(() => {
    if (!completion || completion.tier !== 2) return;
    setSwapSeq(completion.seq);
    const t = setTimeout(() => setSwapSeq(null), 4800);
    return () => clearTimeout(t);
  }, [completion?.seq]);
  const glowSeq = completion && completion.tier >= 1 ? completion.seq : null;
  const sittingMs = engine.sitting.value.activeMs;
  const [hoverInfo, setHoverInfo] = useState<HoverPreview | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    setPrefersDark(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Progress, scrubbing and word count cover the counted main text (see bodyEndToken)
  const totalTokens = doc ? engine.bodyEndToken.value : 0;
  const inBackMatter = Boolean(doc) && totalTokens < (doc?.tokens.length ?? 0) && currentIndex >= totalTokens;
  const activeHeading =
    doc && activeHeadingIndex >= 0 ? doc.headings[activeHeadingIndex] ?? null : null;
  const docTitle = doc?.meta.title?.trim() || 'Nova Reader';

  const resolvedTheme = resolveTheme(settings.theme, prefersDark, settings.customThemeBg);
  const currentlyDark = resolvedTheme === 'dark' || resolvedTheme === 'oled';
  const isSystemTheme = settings.theme === 'system';

  const computeHoverFromClientX = (clientX: number): HoverPreview | null => {
    const el = trackRef.current;
    if (!el || !doc || totalTokens === 0) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return null;

    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const tokenIdx = Math.max(
      0,
      Math.min(totalTokens - 1, Math.round(ratio * Math.max(0, totalTokens - 1))),
    );
    const tok = doc.tokens[tokenIdx];
    let headingTitle = '';
    if (tok && tok.headingIndex >= 0 && doc.headings[tok.headingIndex]) {
      headingTitle = doc.headings[tok.headingIndex].title;
    } else {
      const matched = doc.headings.find(
        (h) => tokenIdx >= h.startToken && tokenIdx < h.endToken,
      );
      if (matched) headingTitle = matched.title;
    }

    const remMs = engine.getRangeDurationMs(tokenIdx, totalTokens);
    const pct = Math.round(ratio * 100);
    return {
      xPct: ratio * 100,
      tokenIdx,
      headingTitle,
      pct,
      remMs,
    };
  };

  const handleTrackPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !doc || totalTokens === 0) return;
    const el = trackRef.current;
    if (!el) return;
    try {
      el.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore synthetic event environments without pointer capture
    }
    isDraggingRef.current = true;
    const info = computeHoverFromClientX(e.clientX);
    if (info) {
      setHoverInfo(info);
      engine.navigate(info.tokenIdx, 'progress');
    }
  };

  const handleTrackPointerMove = (e: PointerEvent) => {
    const info = computeHoverFromClientX(e.clientX);
    if (info) {
      setHoverInfo(info);
      if (isDraggingRef.current) {
        engine.navigate(info.tokenIdx, 'progress');
      }
    }
  };

  const handleTrackPointerEnd = (e: PointerEvent) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    // The drag was one jump: the next click on the bar gets its own Go back
    engine.endJumpRun();
    try {
      trackRef.current?.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleTrackPointerLeave = () => {
    if (!isDraggingRef.current) {
      setHoverInfo(null);
    }
  };

  const handleTrackKeyDown = (e: KeyboardEvent) => {
    if (!doc || totalTokens === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      engine.stepWord(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      engine.stepWord(1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      engine.seekToToken(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      engine.seekToToken(totalTokens - 1);
    }
  };

  const handleThemeClick = () => {
    updateSettings({ theme: currentlyDark ? 'light' : 'dark' });
  };

  const handleThemeContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    updateSettings({ theme: 'system' });
  };

  const headingTicks =
    doc && totalTokens > 0
      ? doc.headings.filter((h) => (h.level === 1 || h.level === 2) && h.startToken < totalTokens)
      : [];

  const displayWord = totalTokens > 0 ? Math.min(totalTokens, currentIndex + 1) : 0;

  const progressTrack = (
    <div
      ref={trackRef}
      class="nova-progress-track"
      role="slider"
      tabIndex={0}
      aria-label="Reading progress"
      aria-valuemin={0}
      aria-valuemax={Math.max(0, totalTokens - 1)}
      aria-valuenow={currentIndex}
      onPointerDown={handleTrackPointerDown}
      onPointerMove={handleTrackPointerMove}
      onPointerUp={handleTrackPointerEnd}
      onPointerCancel={handleTrackPointerEnd}
      onPointerLeave={handleTrackPointerLeave}
      onKeyDown={handleTrackKeyDown}
    >
      <div
        key={glowSeq !== null ? `fill-${glowSeq}` : 'fill'}
        class={`nova-progress-fill${glowSeq !== null ? ' is-complete-glow' : ''}`}
        style={{
          transform: `scaleX(${Math.max(0, Math.min(1, progressRatio))})`,
          transformOrigin: 'left center',
        }}
      />
      {/* Sections marked unread: a faint hatched span over the line, not counted as read */}
      {totalTokens > 0 &&
        engine.unreadRanges.value.map(([a, b]) => {
          const hi = Math.min(b, totalTokens);
          if (hi <= a) return null;
          const all = engine.getRangeDurationMs(0, totalTokens);
          const at = (t: number) => (all > 0 ? engine.getRangeDurationMs(0, t) / all : t / totalTokens) * 100;
          const left = at(a);
          return (
            <span
              key={`u${a}`}
              class="nova-progress-unread"
              title="Marked unread"
              style={{ left: `${left}%`, width: `${Math.max(0.4, at(hi) - left)}%` }}
            />
          );
        })}
      {headingTicks.map((h) => (
        <span
          key={h.headingIndex}
          class={`nova-progress-tick nova-progress-tick-h${h.level}`}
          style={{ left: `${(h.startToken / totalTokens) * 100}%` }}
        />
      ))}
      {searchMarks.value.ratios.map((r, i) => (
        <span
          key={`s${i}`}
          class={`nova-progress-search-mark${searchMarks.value.active === r ? ' is-active' : ''}`}
          style={{ left: `${Math.max(0, Math.min(1, r)) * 100}%` }}
        />
      ))}
      {showLineTick && totalTokens > 0 && (
        <span
          class="nova-progress-line-tick"
          title="Your line"
          style={{
            left: `${
              Math.min(
                100,
                engine.getRangeDurationMs(0, totalTokens) > 0
                  ? (engine.getRangeDurationMs(0, lineIndex) / engine.getRangeDurationMs(0, totalTokens)) * 100
                  : (lineIndex / totalTokens) * 100,
              )
            }%`,
          }}
        />
      )}
      {hoverInfo && (
        <div
          class="nova-progress-tooltip"
          style={{
            left: `${hoverInfo.xPct}%`,
            transform:
              hoverInfo.xPct < 14
                ? 'translateX(0%)'
                : hoverInfo.xPct > 86
                  ? 'translateX(-100%)'
                  : 'translateX(-50%)',
          }}
        >
          {hoverInfo.headingTitle ? `${hoverInfo.headingTitle} • ` : ''}
          {hoverInfo.pct}% • {formatDuration(hoverInfo.remMs)} left
        </div>
      )}
    </div>
  );

  if (props.layout) {
    const section = activeHeading && activeHeading.title !== docTitle ? activeHeading.title : null;
    const left =
      swapSeq !== null && completion
        ? `${completion.words.toLocaleString()} words`
        : totalTokens > 0
          ? inBackMatter
            ? 'main text done'
            : `${formatShortDuration(remainingMs)} left`
          : '';
    return (
      <header class={`nova-top-hud nova-phone-hud is-${props.layout}`}>
        {progressTrack}
        <div class={`nova-hud-row nova-phone-hud-row${swapSeq !== null ? ' is-reward' : ''}`}>
          {props.onClose ? (
            <button type="button" class="nova-phone-hud-close" onClick={props.onClose} aria-label="Close reader" title="Close">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          ) : null}
          <div class="nova-phone-hud-title" title={section ? `${section} · ${docTitle}` : docTitle}>
            {props.layout === 'landscape' ? (
              <>
                <b>{docTitle}</b>
                {section ? <span> · {section}</span> : null}
              </>
            ) : (
              <>
                <b>{section ?? docTitle}</b>
                {section ? <span> · {docTitle}</span> : null}
              </>
            )}
          </div>
          <span class="nova-phone-hud-left" role={swapSeq !== null ? 'status' : undefined}>
            {left}
          </span>
        </div>
      </header>
    );
  }

  return (
    <header class="nova-top-hud">
      {progressTrack}
      <div class={`nova-hud-row${showHints ? ' is-hints' : ''}${swapSeq !== null ? ' is-reward' : ''}`}>
        <div class="nova-hud-left">
          <span class="nova-hud-title" title={docTitle}>
            {docTitle}
          </span>
          {activeHeading && activeHeading.title !== docTitle && (
            <>
              <span class="nova-hud-sep" aria-hidden="true">
                /
              </span>
              <span class="nova-hud-section" title={activeHeading.title}>
                {activeHeading.title}
              </span>
            </>
          )}
        </div>

        <div class={`nova-hud-center${swapSeq !== null ? ' is-swapped' : ''}`}>
          {swapSeq !== null && completion && (
            <span key={`swap-${swapSeq}`} class="nova-hud-reward-line" role="status">
              {completion.words.toLocaleString()} words
              {sittingMs >= 1000 ? ` · ${formatDuration(sittingMs)}` : ''}
            </span>
          )}
          <span
            class={`nova-hud-wpm${targetRampActive && settings.targetWpm > 0 ? ' is-ramping' : ''}`}
            title={
              targetRampActive && settings.targetWpm > 0
                ? `Target ramp active: ${Math.round(effectiveWpm)} → ${settings.targetWpm} WPM`
                : 'Current reading speed'
            }
          >
            {Math.round(effectiveWpm)}
            {targetRampActive && settings.targetWpm > 0 && (
              <>
                <span class="nova-wpm-arrow" aria-hidden="true">
                  {' '}
                  →{' '}
                </span>
                <span class="nova-wpm-target">{settings.targetWpm}</span>
              </>
            )}{' '}
            WPM
          </span>
          <span class="nova-hud-meta-dot" aria-hidden="true">
            •
          </span>
          <span class="nova-hud-words">
            {displayWord.toLocaleString()} / {totalTokens.toLocaleString()}
          </span>
          {totalTokens > 0 && (
            <>
              <span class="nova-hud-meta-dot" aria-hidden="true">
                •
              </span>
              <span class="nova-hud-eta">
                {inBackMatter ? 'main text done' : `~${formatDuration(remainingMs)} left`}
              </span>
            </>
          )}
        </div>

        <div class="nova-hud-actions">
          <button
            type="button"
            class={`nova-hud-btn nova-theme-btn${isSystemTheme ? ' is-system' : ''}`}
            onClick={handleThemeClick}
            onContextMenu={handleThemeContextMenu}
            aria-label={
              isSystemTheme
                ? `Theme: follow system (${resolvedTheme}). Click to toggle, right-click to keep following.`
                : `Theme: ${resolvedTheme}. Click to toggle, right-click to follow system.`
            }
            title={
              isSystemTheme
                ? `Follow system (${resolvedTheme}): click to toggle light/dark, right-click to follow the system`
                : `Theme: ${resolvedTheme} — Click to toggle, Right-click to follow system`
            }
          >
            {currentlyDark ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            )}
            {isSystemTheme && (
              <span class="nova-system-badge" title="Follow system">
                Auto
              </span>
            )}
          </button>

          <button
            type="button"
            class="nova-hud-btn nova-typo-btn"
            onClick={() => props.onToggleTypography?.()}
            aria-label="Text and appearance"
            title="Text and appearance"
          >
            <span class="nova-aa-glyph">Aa</span>
          </button>

          <button
            type="button"
            class="nova-hud-btn nova-highlights-btn"
            onClick={() => props.onToggleHighlights?.()}
            aria-label={`Highlights and bookmarks (${highlights.length})`}
            title={withKeys('Highlights and bookmarks', 'bookmark.sentence')}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
            </svg>
            {highlights.length > 0 && <span class="nova-badge">{highlights.length}</span>}
          </button>

          <button
            type="button"
            class="nova-hud-btn nova-cmd-btn nova-hintable"
            onClick={() => props.onOpenCommandPalette?.()}
            aria-label="Command palette"
            title={withKeys('Command palette', 'palette.open')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            {paletteKeys.length > 0 && <span class="nova-kbd-hint">{formatKey(paletteKeys[0])}</span>}
          </button>

          {props.onClose && (
            <button
              type="button"
              class="nova-hud-btn nova-close-btn nova-hintable"
              onClick={props.onClose}
              aria-label="Close reader"
              title={withKeys('Close', 'ui.close')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
              <KeyCaps id="ui.close" max={1} />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
