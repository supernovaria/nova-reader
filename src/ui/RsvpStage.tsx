import { useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import { TokenFlag, type StageProps, type Token } from '../shared/types';

export interface RsvpStageProps extends StageProps {
  compact?: boolean;
}

function getTokenTextStyle(token: Token | null): JSX.CSSProperties {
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

  if (parenDepth > 0) {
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
      class={compact ? 'nova-rsvp-stage nova-rsvp-stage--compact' : 'nova-rsvp-stage'}
      onWheel={handleWheel}
    >
      <div class="nova-rsvp-focal-frame">
        <div class="nova-focus-line-top" aria-hidden="true" />
        <div class="nova-word-grid" aria-live="off">
          <div class="nova-word-before-cell">
            {headingBadge && (
              <span class="nova-rsvp-cue nova-rsvp-heading-badge" aria-hidden="true">
                {headingBadge}
              </span>
            )}
            {parenCues && (
              <span class="nova-rsvp-cue nova-rsvp-paren-cue" aria-hidden="true">
                {parenCues}
              </span>
            )}
            {continuationCue && (
              <span class="nova-rsvp-cue nova-rsvp-cont-cue" aria-hidden="true">
                {continuationCue}
              </span>
            )}
            <span class="nova-word-before" style={wordStyle}>
              {beforeText}
            </span>
          </div>
          <span class="nova-word-orp" style={wordStyle}>
            {orpText}
          </span>
          <span class="nova-word-after" style={wordStyle}>
            {afterText}
          </span>
        </div>
        <div class="nova-focus-line-bottom" aria-hidden="true" />
      </div>
    </div>
  );
}
