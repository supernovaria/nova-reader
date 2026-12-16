import { useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import { splitMathToken } from '../shared/math-render';
import { TokenFlag, type StageProps, type Token } from '../shared/types';

export interface RsvpStageProps extends StageProps {
  compact?: boolean;
}

/** @param dim Fade words inside parentheses; off for the pivot letter, which stays full colour */
function getTokenTextStyle(token: Token | null, dim = true): JSX.CSSProperties {
  if (!token) return {};

  const style: JSX.CSSProperties = {};
  const { flags, linkUrl, parenDepth } = token;

  if (flags & TokenFlag.Bold) {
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

export function RsvpStage({ engine, compact }: RsvpStageProps) {
  const lastRewindAtRef = useRef(0);

  const doc = engine.doc.value;
  const chunk = engine.activeChunk.value;
  const block = engine.activeBlock.value;
  const currentIndex = engine.currentIndex.value;

  const primaryToken =
    doc && doc.tokens.length > 0
      ? doc.tokens[Math.max(0, Math.min(doc.tokens.length - 1, currentIndex))]
      : null;

  const text = chunk?.text ?? '';
  const orpOffset = chunk ? Math.max(0, Math.min(text.length, chunk.orpOffset)) : 0;
  const orpEnd = chunk ? Math.max(orpOffset, Math.min(text.length, orpOffset + chunk.orpLength)) : 0;

  // A single formula: show it whole and centred (rendered MathML), not split at an ORP
  const mathParts =
    primaryToken &&
    primaryToken.flags & TokenFlag.Math &&
    chunk &&
    chunk.endToken - chunk.startToken === 1
      ? splitMathToken(primaryToken.raw, doc?.math)
      : null;

  const beforeText = text.slice(0, orpOffset);
  const orpText = text.slice(orpOffset, orpEnd);
  const afterText = text.slice(orpEnd);

  const headingBadge = block?.type === 'heading' ? '#'.repeat(block.level) : null;
  const parenCues =
    primaryToken && primaryToken.parenContext.length > 0
      ? primaryToken.parenContext.join(' ')
      : null;
  const continuationCue = primaryToken?.continuation ?? null;
  const wordStyle = getTokenTextStyle(primaryToken);
  const orpStyle = getTokenTextStyle(primaryToken, false);

  // Paused: a few faint words either side of the current word, from the same block
  const paused = !engine.playing.value;
  const skipCitations = engine.settings.value.skipCitations;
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

  return (
    <div
      class={[
        'nova-rsvp-stage',
        compact ? 'nova-rsvp-stage--compact' : '',
        paused ? 'is-paused' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      onWheel={handleWheel}
    >
      <div class="nova-rsvp-focal-frame">
        <div class="nova-focus-line-top" aria-hidden="true" />
        <div class="nova-word-grid" aria-live="off">
          <div class="nova-word-before-cell">
            {/* Keyed, and null when absent: an unkeyed '' child let Preact reuse the previous
                word's node as the context span, which then faded out showing the old word. */}
            {contextBefore ? (
              <span key="context" class="nova-rsvp-context nova-rsvp-context--before" aria-hidden="true">
                {contextBefore}
              </span>
            ) : null}
            {headingBadge ? (
              <span key="heading" class="nova-rsvp-cue nova-rsvp-heading-badge" aria-hidden="true">
                {headingBadge}
              </span>
            ) : null}
            {parenCues ? (
              <span key="paren" class="nova-rsvp-cue nova-rsvp-paren-cue" aria-hidden="true">
                {parenCues}
              </span>
            ) : null}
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
            <span class="nova-word-orp" style={orpStyle}>
              {orpText}
            </span>
          )}
          <span class="nova-word-after">
            <span key="word" style={wordStyle}>
              {mathParts ? mathParts.suffix : afterText}
            </span>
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
