import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { getTokenDelayMs } from '../engine/timing';
import { splitMathToken } from '../shared/math-render';
import { TokenFlag, type StageProps, type Token } from '../shared/types';
import { CUE_SCALE, cueLift, measureContext, shiftPivot, type CueKind } from './rsvp/cues';
import { headingDepths, headingMark } from './rsvp/heading-mark';
import { pieceOrp, pieceShares, planLongWord, type LongWordPlan } from './rsvp/long-word';
import { focalFraction, isStackedStage, STACK_ALIGN, stackOpacity, STACK_ROWS } from './rsvp/peek-stack';
import { isTouchDevice, SpeedButtons, SpeedReadout, TouchHint, WordNavChevron } from './rsvp/TouchOverlays';
import { registerWpmSource } from './touch/touch-feedback';

export interface RsvpStageProps extends StageProps {
  compact?: boolean;
}

/** @param dim Fade words inside parentheses; off for the pivot letter, which stays full colour */
function getTokenTextStyle(
  token: Token | null,
  dim = true,
  headingWeight: number | null = null,
): JSX.CSSProperties {
  if (!token) return {};

  const style: JSX.CSSProperties = {};
  const { flags, linkUrl, parenDepth } = token;

  if (headingWeight) {
    style.fontWeight = headingWeight;
  } else if (flags & TokenFlag.Bold) {
    style.fontWeight = 700;
  }
  if (flags & TokenFlag.Italic) {
    style.fontStyle = 'italic';
  }
  if (flags & TokenFlag.Code) {
    style.fontFamily = 'var(--nova-font-mono)';
  }

  const hasStrike = (flags & TokenFlag.Strike) !== 0;
  const hasLink = Boolean(linkUrl);
  if (hasStrike && hasLink) {
    style.textDecoration = 'line-through underline';
    style.textDecorationThickness = '1px';
    style.textUnderlineOffset = '0.16em';
  } else if (hasStrike) {
    style.textDecoration = 'line-through';
  } else if (hasLink) {
    style.textDecoration = 'underline';
    style.textDecorationThickness = '1px';
    style.textUnderlineOffset = '0.16em';
    style.textDecorationColor = 'var(--nova-text-faint)';
  }

  if (dim && parenDepth > 0) {
    style.opacity = parenDepth === 1 ? 0.72 : parenDepth === 2 ? 0.58 : 0.5;
  }

  return style;
}

/** Layout facts the long-word planner needs, read from the DOM after each resize. */
interface StageGeometry {
  width: number;
  fontPx: number;
  family: string;
}


interface CueSpec {
  key: string;
  text: string;
  kind: CueKind;
  cls: string;
}

function cueSpan(c: CueSpec, family: string, after = false) {
  const lift = cueLift(c.text, c.kind, family);
  return (
    <span
      key={c.key}
      class={`nova-rsvp-cue ${c.cls}${after ? ' nova-rsvp-cue--after' : ''}`}
      style={{ top: `${(-lift).toFixed(3)}em` }}
      aria-hidden="true"
    >
      {c.text}
    </span>
  );
}

interface StackRow {
  key: string;
  before: string;
  orp: string;
  after: string;
  opacity: number;
}

export function RsvpStage({ engine, compact }: RsvpStageProps) {
  const lastRewindAtRef = useRef(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<StageGeometry | null>(null);
  const [stageBox, setStageBox] = useState<{ width: number; height: number } | null>(null);
  const [fontsTick, setFontsTick] = useState(0);
  const [touch] = useState(isTouchDevice);

  // The speed readout measures each stroke from the engine's speed
  useEffect(() => registerWpmSource(() => engine.effectiveWpm.value), [engine]);

  // Portrait / narrow stages stack the paused context above and below the word
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const read = () => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      setStageBox((b) => (b && b.width === width && b.height === height ? b : { width, height }));
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(stage);
    return () => ro.disconnect();
  }, []);

  const doc = engine.doc.value;
  const chunk = engine.activeChunk.value;
  const block = engine.activeBlock.value;
  // Heading badge depth relative to the levels this document uses (computed once per doc)
  const headingLevels = useMemo(
    () => headingDepths((doc?.blocks ?? []).flatMap((b) => (b.type === 'heading' ? [b.level] : []))),
    [doc],
  );
  const currentIndex = engine.currentIndex.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;

  const primaryToken =
    doc && doc.tokens.length > 0
      ? doc.tokens[Math.max(0, Math.min(doc.tokens.length - 1, currentIndex))]
      : null;

  // Read the stage's width, word size and resolved font once laid out, and on resize
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const read = () => {
      const cs = getComputedStyle(grid);
      const fontPx = parseFloat(cs.fontSize) || 0;
      const width = grid.clientWidth;
      const family = cs.fontFamily || 'sans-serif';
      setGeometry((g) =>
        g && g.width === width && g.fontPx === fontPx && g.family === family ? g : { width, fontPx, family },
      );
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [compact, settings.rsvpFontSize, settings.rsvpFontFamily, settings.fontFamily]);

  // Re-measure cue lifts and word widths once web fonts finish loading
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts || typeof fonts.addEventListener !== 'function') return;
    const bump = () => setFontsTick((n) => n + 1);
    fonts.addEventListener('loadingdone', bump);
    void fonts.ready?.then(bump);
    return () => fonts.removeEventListener('loadingdone', bump);
  }, []);

  const isHeading = block?.type === 'heading' || Boolean(primaryToken && primaryToken.flags & TokenFlag.HeadingWord);
  const headingWeight = isHeading ? (settings.rsvpHeadingWeight === 'semibold' ? 600 : 700) : null;

  const text = chunk?.text ?? '';
  const isSingle = Boolean(chunk && chunk.endToken - chunk.startToken === 1);

  // A single formula: show it whole and centred (rendered MathML), not split at an ORP
  const mathParts =
    primaryToken && primaryToken.flags & TokenFlag.Math && chunk && isSingle
      ? splitMathToken(primaryToken.raw, doc?.math)
      : null;

  const family = geometry?.family ?? 'sans-serif';

  // Cues left of the word: heading marker, then every open delimiter in nesting order
  const leftCues: CueSpec[] = [];
  if (block?.type === 'heading') {
    leftCues.push({ key: 'heading', text: headingMark(block.level, headingLevels), kind: 'mid', cls: 'nova-rsvp-heading-badge' });
  }
  const openers = primaryToken ? primaryToken.cueContext ?? primaryToken.parenContext : [];
  openers.forEach((ch, i) => {
    const isQuote = ch === '“' || ch === '‘';
    leftCues.push({
      key: `open-${i}`,
      text: ch,
      kind: isQuote ? 'quote' : 'mid',
      cls: isQuote ? 'nova-rsvp-quote-cue' : 'nova-rsvp-paren-cue',
    });
  });
  const closers: CueSpec[] = (primaryToken?.cueClose ?? []).map((ch, i) => ({
    key: `close-${i}`,
    text: ch,
    kind: 'mid' as const,
    cls: 'nova-rsvp-paren-cue',
  }));

  // Long words: shrink a little, or split into pieces shown one after another
  const wordWeight = headingWeight ?? (primaryToken && primaryToken.flags & TokenFlag.Bold ? 700 : 400);
  const wordItalic = Boolean(primaryToken && primaryToken.flags & TokenFlag.Italic);
  const plan: LongWordPlan | null = useMemo(() => {
    if (!geometry || !chunk || mathParts || !text || geometry.width <= 0 || geometry.fontPx <= 0) return null;
    const c = measureContext();
    if (!c || typeof c.measureText !== 'function') return null;
    const font = `${wordItalic ? 'italic ' : ''}${wordWeight} ${geometry.fontPx}px ${geometry.family}`;
    const cueFont = `${400} ${geometry.fontPx * CUE_SCALE}px ${geometry.family}`;
    const width = (s: string, f: string) => {
      c.font = f;
      return c.measureText(s).width;
    };
    // Cues and their gaps take room on their side of the pivot
    const leftCueWidth = leftCues.reduce(
      (sum, cue) => sum + width(cue.text, cueFont) + geometry.fontPx * CUE_SCALE * 0.7,
      0,
    );
    const rightCueWidth = closers.reduce(
      (sum, cue) => sum + width(cue.text, cueFont) + geometry.fontPx * CUE_SCALE * 0.7,
      0,
    );
    const measure = (t: string) => {
      const p = shiftPivot(t, ...orpPair(t), settings.rsvpPivotOffset);
      const orpW = width(t.slice(p.orpOffset, p.orpOffset + p.orpLength), font);
      return {
        before: width(t.slice(0, p.orpOffset), font) + leftCueWidth + orpW / 2,
        after: width(t.slice(p.orpOffset + p.orpLength), font) + rightCueWidth + orpW / 2,
      };
    };
    // The pivot sits at the focal point: the room left and right of it differ. Scale each
    // side to the room of a centred pivot, so the planner can keep thinking in halves.
    const f = focalFraction(settings.rsvpFocalPoint);
    const half = geometry.width / 2;
    const fitted = (t: string) => {
      const m = measure(t);
      return { before: (m.before * 0.5) / f, after: (m.after * 0.5) / (1 - f) };
    };
    return planLongWord(text, half, fitted, settings.rsvpLongWordMinScale, settings.rsvpSplitLongWords && isSingle);
    // leftCues/closers derive from primaryToken and block, both in the deps through currentIndex
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    geometry,
    fontsTick,
    text,
    currentIndex,
    isSingle,
    Boolean(mathParts),
    wordWeight,
    wordItalic,
    settings.rsvpPivotOffset,
    settings.rsvpLongWordMinScale,
    settings.rsvpSplitLongWords,
    settings.rsvpFocalPoint,
    leftCues.length,
    closers.length,
  ]);

  const pieces = plan && plan.pieces.length > 1 ? plan.pieces : null;
  const scale = plan?.scale ?? 1;
  const planKey = `${currentIndex}|${text}|${pieces ? pieces.join('|') : ''}`;
  const [pieceState, setPieceState] = useState<{ key: string; index: number }>({ key: '', index: 0 });
  const pieceIndex = pieces && pieceState.key === planKey ? Math.min(pieceState.index, pieces.length - 1) : 0;

  // Advance through the pieces within the word's own time while playing
  useEffect(() => {
    if (!pieces || !playing || !doc) return;
    const shares = pieceShares(pieces);
    const total = getTokenDelayMs(doc, currentIndex, settings, engine.effectiveWpm.value);
    if (!(total > 0)) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let at = 0;
    for (let k = pieceIndex; k < pieces.length - 1; k++) {
      at += shares[k] * total;
      const next = k + 1;
      timers.push(setTimeout(() => setPieceState({ key: planKey, index: next }), at));
    }
    return () => timers.forEach(clearTimeout);
    // pieceIndex is deliberately read only when scheduling starts (resume continues from it)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, playing]);

  const shown = pieces ? pieces[pieceIndex] : text;
  const baseOrp = pieces
    ? orpPair(shown)
    : ([chunk ? chunk.orpOffset : 0, chunk ? chunk.orpLength : 0] as [number, number]);
  const pivot = shiftPivot(shown, baseOrp[0], baseOrp[1], settings.rsvpPivotOffset);
  const orpOffset = Math.max(0, Math.min(shown.length, pivot.orpOffset));
  const orpEnd = Math.max(orpOffset, Math.min(shown.length, orpOffset + pivot.orpLength));

  const beforeText = shown.slice(0, orpOffset);
  const orpText = shown.slice(orpOffset, orpEnd);
  const afterText = shown.slice(orpEnd);

  // Later pieces of a split word, and the later parts of hyphenated compounds, get a faint hyphen
  const continuationCue = pieces && pieceIndex > 0 ? '-' : primaryToken?.continuation ?? null;
  const wordStyle = getTokenTextStyle(primaryToken, true, headingWeight);
  const orpStyle = getTokenTextStyle(primaryToken, false, headingWeight);
  const scaleStyle: JSX.CSSProperties | undefined = scale !== 1 ? { fontSize: `${scale}em` } : undefined;

  // Paused: a few faint words either side of the current word, from the same block
  const paused = !playing;
  const skipCitations = settings.skipCitations;
  const CONTEXT_WORDS = 4;
  // Portrait / narrow: one word per line above and below instead of beside the word
  const stacked = paused && Boolean(stageBox && isStackedStage(stageBox.width, stageBox.height));
  const rows = STACK_ROWS[compact ? 'compact' : 'full'];
  const speedButtons = touch && settings.touchGestures && settings.touchSpeedControl === 'buttons';
  const wantBefore = stacked ? rows.before : CONTEXT_WORDS;
  // The - / + buttons sit below the word: fewer stacked words there
  const wantAfter = stacked ? (speedButtons ? Math.min(rows.after, 3) : rows.after) : CONTEXT_WORDS;
  const before: string[] = [];
  const after: string[] = [];
  if (paused && doc && chunk && block && 'startToken' in block) {
    const wordOf = (t: Token): string | null => {
      if (skipCitations && t.flags & TokenFlag.Citation) return null;
      return skipCitations && t.strippedDisplay ? t.strippedDisplay : t.display;
    };
    for (let i = chunk.startToken - 1; i >= block.startToken && before.length < wantBefore; i--) {
      const w = wordOf(doc.tokens[i]);
      if (w) before.unshift(w);
    }
    for (let i = chunk.endToken; i < block.endToken && after.length < wantAfter; i++) {
      const w = wordOf(doc.tokens[i]);
      if (w) after.push(w);
    }
  }
  const contextBefore = stacked ? '' : before.join(' ');
  const contextAfter = stacked ? '' : after.join(' ');
  const stackRow = (w: string, distance: number, key: string): StackRow => {
    if (STACK_ALIGN === 'left') return { key, before: '', orp: '', after: w, opacity: stackOpacity(distance) };
    const p = shiftPivot(w, ...orpPair(w), settings.rsvpPivotOffset);
    const end = p.orpOffset + p.orpLength;
    return { key, before: w.slice(0, p.orpOffset), orp: w.slice(p.orpOffset, end), after: w.slice(end), opacity: stackOpacity(distance) };
  };
  // Keyed by distance from the word, so stepping through words updates rows in place
  const stackAbove = stacked ? before.map((w, i) => stackRow(w, before.length - i, `b${before.length - i}`)) : [];
  const stackBelow = stacked ? after.map((w, i) => stackRow(w, i + 1, `a${i + 1}`)) : [];

  const handleWheel = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    if (e.deltaY < -20) {
      e.preventDefault();
      const now = Date.now();
      if (now - lastRewindAtRef.current >= 240) {
        lastRewindAtRef.current = now;
        engine.rewindSentence();
      }
    }
  };

  const focal = focalFraction(settings.rsvpFocalPoint);
  const stageStyle = {
    '--nova-rsvp-cue-opacity': String(settings.rsvpCueOpacity),
    '--nova-rsvp-context-scale': String(settings.rsvpPauseContextScale),
    '--nova-rsvp-focal': `${(focal * 100).toFixed(2)}%`,
    '--nova-rsvp-focal-l': `${(focal * 100).toFixed(2)}fr`,
    '--nova-rsvp-focal-r': `${((1 - focal) * 100).toFixed(2)}fr`,
  } as JSX.CSSProperties;

  const touchOn = touch && settings.touchGestures;
  const speedDrag = settings.touchGestures && settings.touchSpeedControl === 'drag';
  const renderStack = (list: StackRow[], where: 'above' | 'below') =>
    list.length ? (
      <div class={`nova-rsvp-stack nova-rsvp-stack--${where}`} data-align={STACK_ALIGN} aria-hidden="true">
        {list.map((r) => (
          <div key={r.key} class="nova-rsvp-stack-row" style={{ opacity: r.opacity }}>
            <span class="nova-rsvp-stack-before">{r.before}</span>
            <span class="nova-rsvp-stack-orp">{r.orp}</span>
            <span class="nova-rsvp-stack-after">{r.after}</span>
          </div>
        ))}
      </div>
    ) : null;

  return (
    <div
      class={[
        'nova-rsvp-stage',
        compact ? 'nova-rsvp-stage--compact' : '',
        paused ? 'is-paused' : '',
        stacked ? 'is-stacked' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={stageStyle}
      onWheel={handleWheel}
      ref={stageRef}
      data-nova-speed-drag={speedDrag ? '' : undefined}
    >
      <div class="nova-rsvp-focal-frame">
        {/* Above the word: the speed readout and side-step chevron on top, then the
            stacked context; anchored to the frame's top so nothing moves the word */}
        <div class="nova-rsvp-overhead">
          <div class="nova-rsvp-indicators">
            <SpeedReadout engine={engine} />
            <WordNavChevron />
          </div>
          {renderStack(stackAbove, 'above')}
        </div>
        <div class="nova-focus-line-top" aria-hidden="true" />
        <div class="nova-word-grid" aria-live="off" ref={gridRef}>
          <div class="nova-word-before-cell" style={scaleStyle}>
            {/* Keyed, and null when absent: an unkeyed '' child let Preact reuse the previous
                word's node as the context span, which then faded out showing the old word. */}
            {contextBefore ? (
              <span key="context" class="nova-rsvp-context nova-rsvp-context--before" aria-hidden="true">
                {contextBefore}
              </span>
            ) : null}
            {leftCues.map((c) => cueSpan(c, family))}
            {continuationCue ? (
              <span key="cont" class="nova-rsvp-cue nova-rsvp-cont-cue" aria-hidden="true">
                {continuationCue}
              </span>
            ) : null}
            <span key="word" class="nova-word-before" style={wordStyle}>
              {mathParts ? mathParts.prefix : beforeText}
            </span>
          </div>
          {mathParts ? (
            <span
              class="nova-word-orp nova-rsvp-math"
              // Sanitized at ingestion through a MathML allowlist (src/ingestion/mathml.ts)
              dangerouslySetInnerHTML={{ __html: mathParts.mathMl }}
            />
          ) : (
            <span class="nova-word-orp" style={{ ...orpStyle, ...scaleStyle }}>
              {orpText}
            </span>
          )}
          <span class="nova-word-after" style={scaleStyle}>
            <span key="word" style={wordStyle}>
              {mathParts ? mathParts.suffix : afterText}
            </span>
            {closers.map((c) => cueSpan(c, family, true))}
            {contextAfter ? (
              <span key="context" class="nova-rsvp-context nova-rsvp-context--after" aria-hidden="true">
                {contextAfter}
              </span>
            ) : null}
          </span>
        </div>
        <div class="nova-focus-line-bottom" aria-hidden="true" />
        {renderStack(stackBelow, 'below')}
      </div>
      {speedButtons ? <SpeedButtons engine={engine} /> : null}
      {touchOn ? <TouchHint engine={engine} playing={playing} speedDrag={speedDrag} /> : null}
    </div>
  );
}

/** ORP of arbitrary text (pieces of a split word), as [offset, length]. */
function orpPair(t: string): [number, number] {
  const o = pieceOrp(t);
  return [o.orpOffset, o.orpLength];
}
