import { TokenFlag, type NovaDocument } from '../shared/types';

export interface TtsController {
  start(
    doc: NovaDocument,
    startToken: number,
    rate: number,
    voiceURI: string | null,
    skipCitations?: boolean,
  ): void;
  stop(): void;
  readonly active: boolean;
}

interface SpokenTokenSpan {
  tokenIndex: number;
  startChar: number;
  endChar: number;
  weight: number;
}

function getSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
    return window.speechSynthesis;
  }
  if (typeof globalThis !== 'undefined' && 'speechSynthesis' in globalThis) {
    return (globalThis as unknown as { speechSynthesis?: SpeechSynthesis }).speechSynthesis ?? null;
  }
  return null;
}

function getUtteranceCtor(): typeof SpeechSynthesisUtterance | null {
  if (typeof SpeechSynthesisUtterance !== 'undefined') {
    return SpeechSynthesisUtterance;
  }
  if (typeof globalThis !== 'undefined' && 'SpeechSynthesisUtterance' in globalThis) {
    return (
      (globalThis as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
        .SpeechSynthesisUtterance ?? null
    );
  }
  return null;
}

/**
 * Synchronized local Web Speech controller:
 * speaks one sentence at a time, maps `onboundary` word events back to tokenIndex,
 * and drives a fallback interpolated word timer until real word boundaries fire.
 */
export function createTtsController(callbacks: {
  onTokenAdvance: (tokenIndex: number) => void;
  onEnd: () => void;
}): TtsController {
  let active = false;
  let generation = 0;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

  function clearFallback(): void {
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  }

  function buildSentenceSpans(
    doc: NovaDocument,
    fromIndex: number,
    skipCitations: boolean,
  ): { text: string; spans: SpokenTokenSpan[]; nextIndex: number } | null {
    const tokens = doc.tokens;
    let cursor = Math.max(0, fromIndex);

    // Advance until we find a speakable token
    while (cursor < tokens.length) {
      const tok = tokens[cursor];
      if (tok.flags & TokenFlag.InspectableMedia) {
        cursor++;
        continue;
      }
      if (skipCitations && (tok.flags & TokenFlag.Citation)) {
        cursor++;
        continue;
      }
      const display = skipCitations && tok.strippedDisplay != null ? tok.strippedDisplay : tok.display;
      if (!display.trim()) {
        cursor++;
        continue;
      }
      break;
    }

    if (cursor >= tokens.length) return null;

    const targetSentenceId = tokens[cursor].sentenceId;
    const spans: SpokenTokenSpan[] = [];
    let text = '';
    let i = cursor;

    while (i < tokens.length && tokens[i].sentenceId === targetSentenceId) {
      const tok = tokens[i];
      if (
        !(tok.flags & TokenFlag.InspectableMedia) &&
        !(skipCitations && (tok.flags & TokenFlag.Citation))
      ) {
        const display =
          skipCitations && tok.strippedDisplay != null ? tok.strippedDisplay : tok.display;
        if (display.trim().length > 0) {
          if (text.length > 0) {
            const prevTok = tokens[spans[spans.length - 1].tokenIndex];
            if (prevTok.continuation !== '-' && prevTok.continuation !== '/') {
              text += ' ';
            }
          }
          const startChar = text.length;
          text += display;
          const endChar = text.length;
          spans.push({
            tokenIndex: tok.index,
            startChar,
            endChar,
            weight: Math.max(3, display.length),
          });
        }
      }
      i++;
    }

    if (spans.length === 0) {
      return buildSentenceSpans(doc, i, skipCitations);
    }

    return { text, spans, nextIndex: i };
  }

  function findTokenForCharIndex(spans: SpokenTokenSpan[], charIndex: number): number {
    for (let i = 0; i < spans.length; i++) {
      if (charIndex < spans[i].endChar) {
        return spans[i].tokenIndex;
      }
    }
    return spans[spans.length - 1].tokenIndex;
  }

  function speakSentenceFrom(
    doc: NovaDocument,
    fromIndex: number,
    rate: number,
    voiceURI: string | null,
    skipCitations: boolean,
    gen: number,
  ): void {
    if (!active || gen !== generation) return;

    const synth = getSpeechSynthesis();
    const UtteranceCtor = getUtteranceCtor();
    if (!synth || !UtteranceCtor) {
      active = false;
      callbacks.onEnd();
      return;
    }

    const built = buildSentenceSpans(doc, fromIndex, skipCitations);
    if (!built) {
      active = false;
      callbacks.onEnd();
      return;
    }

    const { text, spans, nextIndex } = built;
    const safeRate = Math.max(0.5, Math.min(3.0, rate));
    const utt = new UtteranceCtor(text);
    utt.rate = safeRate;

    if (voiceURI && typeof synth.getVoices === 'function') {
      const voice = synth.getVoices().find((v) => v.voiceURI === voiceURI);
      if (voice) {
        utt.voice = voice;
      }
    }

    // Highlight first token of the sentence immediately
    callbacks.onTokenAdvance(spans[0].tokenIndex);

    // Fallback interpolated timer for voices/platforms that omit word boundary events
    clearFallback();
    let fallbackCursor = 1;
    let boundarySeen = false;

    const scheduleFallbackStep = () => {
      if (!active || gen !== generation || boundarySeen || fallbackCursor >= spans.length) {
        fallbackTimer = null;
        return;
      }
      const prevSpan = spans[fallbackCursor - 1];
      const baseWordMs = (60000 / (190 * safeRate)) * (prevSpan.weight / 6);
      const delayMs = Math.max(90, Math.min(900, baseWordMs));
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (!active || gen !== generation || boundarySeen) return;
        const span = spans[fallbackCursor];
        if (span) {
          callbacks.onTokenAdvance(span.tokenIndex);
          fallbackCursor++;
          scheduleFallbackStep();
        }
      }, delayMs);
    };

    if (spans.length > 1) {
      scheduleFallbackStep();
    }

    utt.onboundary = (event: SpeechSynthesisEvent) => {
      if (!active || gen !== generation) return;
      if (event.name === 'word') {
        boundarySeen = true;
        clearFallback();
        const tokenIdx = findTokenForCharIndex(spans, event.charIndex ?? 0);
        callbacks.onTokenAdvance(tokenIdx);
      }
    };

    utt.onend = () => {
      if (!active || gen !== generation) return;
      clearFallback();
      if (nextIndex < doc.tokens.length) {
        speakSentenceFrom(doc, nextIndex, safeRate, voiceURI, skipCitations, gen);
      } else {
        active = false;
        callbacks.onEnd();
      }
    };

    utt.onerror = () => {
      if (!active || gen !== generation) return;
      clearFallback();
      active = false;
      callbacks.onEnd();
    };

    synth.speak(utt);
  }

  function start(
    doc: NovaDocument,
    startToken: number,
    rate: number,
    voiceURI: string | null,
    skipCitations = false,
  ): void {
    stop();
    const synth = getSpeechSynthesis();
    if (!synth || !getUtteranceCtor() || doc.tokens.length === 0) {
      active = false;
      callbacks.onEnd();
      return;
    }
    active = true;
    const gen = generation;
    speakSentenceFrom(doc, startToken, rate, voiceURI, skipCitations, gen);
  }

  function stop(): void {
    active = false;
    generation += 1;
    clearFallback();
    const synth = getSpeechSynthesis();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // Ignore environment-specific cancel errors
      }
    }
  }

  return {
    start,
    stop,
    get active() {
      return active;
    },
  };
}
