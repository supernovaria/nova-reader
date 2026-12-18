import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { getTokenDelayMs } from '../engine/timing';
import { splitMathToken } from '../shared/math-render';
import { TokenFlag, type StageProps, type Token } from '../shared/types';
import { CUE_SCALE, cueLift, measureContext, shiftPivot, type CueKind } from './rsvp/cues';
import { headingDepths, headingMark } from './rsvp/heading-mark';
import { pieceOrp, pieceShares, planLongWord, type LongWordPlan } from './rsvp/long-word';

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

export function RsvpStage({ engine, compact }: RsvpStageProps) {
  const lastRewindAtRef = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<StageGeometry | null>(null);
  const [fontsTick, setFontsTick] = useState(0);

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
    const half = geometry.width / 2;
    return planLongWord(text, half, measure, settings.rsvpLongWordMinScale, settings.rsvpSplitLongWords && isSingle);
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
  let contextBefore = '';
  let contextAfter = '';
  if (doc && chunk && block && 'startToken' in block) {
    const wordOf = (t: Token): string | null => {
      if (skipCitations && t.flags & TokenFlag.Citation) return null;
      return skipCitations && t.strippedDisplay ? t.strippedDisplay : t.display;
    };
    const before: string[] = [];
    for (let i = chunk.startToken - 1; i >= block.startToken && before.length < CONTEXT_WORDS; i--) {
      const w = wordOf(doc.tokens[i]);
      if (w) before.unshift(w);
    }
    const after: string[] = [];
    for (let i = chunk.endToken; i < block.endToken && after.length < CONTEXT_WORDS; i++) {
      const w = wordOf(doc.tokens[i]);
      if (w) after.push(w);
    }
    contextBefore = before.join(' ');
    contextAfter = after.join(' ');
  }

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

  const stageStyle = {
    '--nova-rsvp-cue-opacity': String(settings.rsvpCueOpacity),
    '--nova-rsvp-context-scale': String(settings.rsvpPauseContextScale),
  } as JSX.CSSProperties;

  return (
    <div
      class={[
        'nova-rsvp-stage',
        compact ? 'nova-rsvp-stage--compact' : '',
        paused ? 'is-paused' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={stageStyle}
      onWheel={handleWheel}
    >
      <div class="nova-rsvp-focal-frame">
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
      </div>
    </div>
  );
}

/** ORP of arbitrary text (pieces of a split word), as [offset, length]. */
function orpPair(t: string): [number, number] {
  const o = pieceOrp(t);
  return [o.orpOffset, o.orpLength];
}
