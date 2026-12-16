import { computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import { type NovaSettings } from '../shared/settings';
import {
  TokenFlag,
  type ArticleHighlight,
  type Block,
  type IReaderEngine,
  type MediaPolicy,
  type NovaDocument,
  type BackEntry,
  type CompletionEvent,
  type DocSection,
  type FlashEvent,
  type FlashKind,
  type JumpReason,
  type NudgeEvent,
  type PhraseChunk,
  type ReadFilter,
  type ReaderMode,
  type SectionPrompt,
  type SittingStats,
  type ViewAnchor,
  type ViewRequest,
} from '../shared/types';
import { settingsSignal, updateSettings } from '../storage/settings-store';
import { storageClient } from '../storage/storage-client';
import { exportHighlightsToMarkdown } from './markdown-export';
import {
  attachAutoPauseListeners,
  createPlaybackScheduler,
  type PlaybackScheduler,
} from './scheduler';
import { buildPrefixMsArrays, getTokenDelayMs, logisticEase } from './timing';
import { createTtsController, type TtsController } from './tts-controller';

const SESSION_SAVE_DEBOUNCE_MS = 400;

function findBlockById(doc: NovaDocument, blockId: number): Block | null {
  const direct = doc.blocks[blockId];
  if (direct && direct.id === blockId) return direct;
  return doc.blocks.find((b) => b.id === blockId) ?? null;
}

function findBlockIndexById(doc: NovaDocument, blockId: number): number {
  const direct = doc.blocks[blockId];
  if (direct && direct.id === blockId) return blockId;
  return doc.blocks.findIndex((b) => b.id === blockId);
}

function findChunkAt(chunks: PhraseChunk[], tokenIndex: number): PhraseChunk | null {
  let lo = 0;
  let hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const chunk = chunks[mid];
    if (tokenIndex < chunk.startToken) {
      hi = mid - 1;
    } else if (tokenIndex >= chunk.endToken) {
      lo = mid + 1;
    } else {
      return chunk;
    }
  }
  return null;
}

function hiddenSectionAt(f: ReadFilter, idx: number): DocSection | null {
  for (const sec of f.hidden) {
    if (idx >= sec.startToken && idx < sec.endToken) return sec;
  }
  return null;
}

/** First index at or after `fromIndex` that is read: not a hidden citation, not in a collapsed section */
export function nextReadableIndex(doc: NovaDocument, fromIndex: number, f: ReadFilter): number {
  let idx = Math.max(0, fromIndex);
  if (!f.skipCitations && f.hidden.length === 0) return idx;
  while (idx < doc.tokens.length) {
    const hidden = hiddenSectionAt(f, idx);
    if (hidden) {
      idx = hidden.endToken;
    } else if (f.skipCitations && (doc.tokens[idx].flags & TokenFlag.Citation)) {
      idx++;
    } else {
      break;
    }
  }
  return idx;
}

/** Last index at or before `fromIndex` that is read */
export function prevReadableIndex(doc: NovaDocument, fromIndex: number, f: ReadFilter): number {
  let idx = Math.min(doc.tokens.length - 1, fromIndex);
  if (!f.skipCitations && f.hidden.length === 0) return Math.max(0, idx);
  while (idx > 0) {
    const hidden = hiddenSectionAt(f, idx);
    if (hidden) {
      idx = hidden.startToken - 1;
    } else if (f.skipCitations && (doc.tokens[idx].flags & TokenFlag.Citation)) {
      idx--;
    } else {
      break;
    }
  }
  return Math.max(0, idx);
}

function getBlockFirstReadableToken(
  doc: NovaDocument,
  block: Block,
  skipCitations: boolean,
): number {
  if (
    block.type === 'figure' ||
    block.type === 'code-block' ||
    block.type === 'table' ||
    block.type === 'math-block'
  ) {
    return block.tokenIndex;
  }
  if (block.startToken >= block.endToken) return -1;
  for (let i = block.startToken; i < block.endToken && i < doc.tokens.length; i++) {
    if (skipCitations && (doc.tokens[i].flags & TokenFlag.Citation)) {
      continue;
    }
    return i;
  }
  return -1;
}

function getMediaPolicy(block: Block, settings: NovaSettings): MediaPolicy {
  switch (block.type) {
    case 'figure':
      return settings.figurePolicy;
    case 'code-block':
    case 'math-block':
      return settings.codePolicy;
    case 'table':
      return settings.tablePolicy;
    default:
      return 'skip';
  }
}

function buildSyntheticChunk(
  doc: NovaDocument,
  index: number,
  skipCitations: boolean,
): PhraseChunk | null {
  const tok = doc.tokens[index];
  if (!tok) return null;
  const useStripped = skipCitations && tok.strippedDisplay != null;
  return {
    chunkIndex: index,
    startToken: index,
    endToken: index + 1,
    text: useStripped ? tok.strippedDisplay! : tok.display,
    orpOffset: useStripped ? (tok.strippedOrpOffset ?? tok.orpOffset) : tok.orpOffset,
    orpLength: useStripped ? (tok.strippedOrpLength ?? tok.orpLength) : tok.orpLength,
  };
}

const BACK_MATTER_RE =
  /^(?:(?:\d+|[A-Z])(?:\.\d+)*\.?\s+)?(?:references|bibliography|works cited|literature cited|acknowledge?ments?|appendix|appendices|supplementary (?:materials?|information)|supplemental materials?)\b/i;

/** First back-matter heading (past the first third, so a TOC can't match), as a token index. */
export function findBackMatterStart(d: NovaDocument): number | null {
  const minToken = d.tokens.length * 0.33;
  for (const h of d.headings) {
    if (h.startToken < minToken) continue;
    if (BACK_MATTER_RE.test(h.title.trim())) return h.startToken;
  }
  return null;
}

export class ReaderEngine implements IReaderEngine {
  readonly doc = signal<NovaDocument | null>(null);
  readonly settings: ReadonlySignal<NovaSettings> = settingsSignal;
  readonly playing = signal<boolean>(false);
  readonly mode = signal<ReaderMode>(settingsSignal.value.defaultMode);
  readonly currentIndex = signal<number>(0);
  /**
   * Reader mode: passive position at the reading line while you scroll (null = same
   * as the focus line). Drives progress, time left and the saved session there.
   */
  readonly readingPosition = signal<number | null>(null);
  /** Index that progress / ETA / section reflect: reading position in Reader mode. */
  readonly displayIndex = computed<number>(() => {
    const rp = this.readingPosition.value;
    return this.mode.value === 'prose' && rp !== null ? rp : this.currentIndex.value;
  });
  readonly effectiveWpm = signal<number>(settingsSignal.value.wpm);
  readonly targetRampActive = signal<boolean>(false);
  readonly activeMediaBlock = signal<Block | null>(null);
  readonly highlights = signal<ArticleHighlight[]>([]);

  // ---- v3 foundations: the signals exist, the behaviour arrives with the engine stream ----
  private readonly _backStack = signal<readonly BackEntry[]>([]);
  readonly backStack: ReadonlySignal<readonly BackEntry[]> = this._backStack;
  private readonly _viewRequest = signal<ViewRequest | null>(null);
  readonly viewRequest: ReadonlySignal<ViewRequest | null> = this._viewRequest;
  private viewAnchorProvider: (() => ViewAnchor | null) | null = null;

  private readonly _backSections = signal<readonly DocSection[]>([]);
  readonly backSections: ReadonlySignal<readonly DocSection[]> = this._backSections;
  /** Sections expanded by hand (ids), on top of the collapse* settings */
  private readonly expandedSections = signal<ReadonlySet<string>>(new Set());
  readonly hiddenSections = computed<readonly DocSection[]>(() => {
    const s = this.settings.value;
    const expanded = this.expandedSections.value;
    const active = this._activeSection.value;
    return this._backSections.value.filter((sec) => {
      if (expanded.has(sec.id) || active?.id === sec.id) return false;
      if (sec.kind === 'references') return s.collapseReferences;
      if (sec.kind === 'comments') return s.collapseComments;
      return s.collapseAppendix;
    });
  });
  private readonly _activeSection = signal<DocSection | null>(null);
  readonly activeSection: ReadonlySignal<DocSection | null> = this._activeSection;
  readonly sectionPrompt = signal<SectionPrompt | null>(null);

  private flashSeq = 0;
  private readonly _flash = signal<FlashEvent | null>(null);
  readonly flash: ReadonlySignal<FlashEvent | null> = this._flash;
  private readonly _nudge = signal<NudgeEvent | null>(null);
  readonly nudge: ReadonlySignal<NudgeEvent | null> = this._nudge;
  private readonly _sitting = signal<SittingStats>({ words: 0, activeMs: 0 });
  readonly sitting: ReadonlySignal<SittingStats> = this._sitting;
  readonly completion = signal<CompletionEvent | null>(null);

  private readonly prefixMs = computed<Float32Array>(() => {
    const d = this.doc.value;
    const s = this.settings.value;
    const wpm = this.effectiveWpm.value;
    if (!d || d.tokens.length === 0) {
      return new Float32Array(1);
    }
    return buildPrefixMsArrays(d, s, wpm);
  });

  readonly totalMs = computed<number>(() => {
    const p = this.prefixMs.value;
    return p[p.length - 1] ?? 0;
  });

  /**
   * End of the main text (exclusive token index). With `progressMainBodyOnly`, back
   * matter (acknowledgements, references, appendices) is left out of progress / ETA.
   */
  readonly bodyEndToken = computed<number>(() => {
    const d = this.doc.value;
    if (!d) return 0;
    const n = d.tokens.length;
    if (!this.settings.value.progressMainBodyOnly) return n;
    return findBackMatterStart(d) ?? n;
  });

  readonly remainingMs = computed<number>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return 0;
    const p = this.prefixMs.value;
    const end = this.bodyEndToken.value;
    const idx = Math.max(0, Math.min(end, this.displayIndex.value));
    return Math.max(0, (p[end] ?? 0) - (p[idx] ?? 0));
  });

  readonly progressRatio = computed<number>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return 0;
    const p = this.prefixMs.value;
    const end = this.bodyEndToken.value;
    const total = p[end] ?? 0;
    const idx = Math.max(0, Math.min(end, this.displayIndex.value));
    if (total > 0) return Math.max(0, Math.min(1, (p[idx] ?? 0) / total));
    if (end <= 1) return 0;
    return Math.max(0, Math.min(1, idx / (end - 1)));
  });

  readonly activeBlock = computed<Block | null>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return null;
    const idx = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const tok = d.tokens[idx];
    return tok ? findBlockById(d, tok.blockId) : null;
  });

  readonly activeHeadingIndex = computed<number>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return -1;
    const idx = Math.max(0, Math.min(d.tokens.length - 1, this.displayIndex.value));
    return d.tokens[idx]?.headingIndex ?? -1;
  });

  readonly activeChunk = computed<PhraseChunk | null>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return null;
    const s = this.settings.value;
    const idx = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const tok = d.tokens[idx];
    if (!tok) return null;

    if (tok.flags & TokenFlag.InspectableMedia) {
      return buildSyntheticChunk(d, idx, s.skipCitations);
    }

    if (s.chunkSize === 2 || s.chunkSize === 3) {
      const pool = s.chunkSize === 2 ? d.chunks2 : d.chunks3;
      const chunk = findChunkAt(pool, idx);
      if (chunk) {
        let hasBlockedToken = false;
        for (let k = chunk.startToken; k < chunk.endToken && k < d.tokens.length; k++) {
          const flags = d.tokens[k].flags;
          if (
            (flags & TokenFlag.InspectableMedia) ||
            (s.skipCitations && (flags & TokenFlag.Citation))
          ) {
            hasBlockedToken = true;
            break;
          }
        }
        if (!hasBlockedToken) {
          return chunk;
        }
      }
    }

    return buildSyntheticChunk(d, idx, s.skipCitations);
  });

  private readonly scheduler: PlaybackScheduler = createPlaybackScheduler();
  private readonly tts: TtsController;
  private readonly cleanupCallbacks: Array<() => void> = [];

  private pausedAtTime = 0;
  private rampWordsRemaining = 0;
  private currentRampFraction = 1;
  private firstTickPending = false;
  /** Cap on how long the first word is held after resuming (resume-in-place), or null */
  private firstTickHoldMs: number | null = null;
  private lastDismissedMediaToken: number | null = null;

  private targetRampStartWpm = settingsSignal.value.wpm;
  private targetRampWordsPlayed = 0;
  private targetRampTotalWords = 1;

  private sessionSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionDirty = false;
  private disposed = false;

  constructor() {
    this.tts = createTtsController({
      onTokenAdvance: (tokenIndex) => {
        if (this.disposed || !this.playing.value) return;
        const d = this.doc.value;
        if (!d || d.tokens.length === 0) return;
        const clamped = Math.max(0, Math.min(d.tokens.length - 1, tokenIndex));
        this.currentIndex.value = clamped;
        this.scheduleSessionSave();
      },
      onEnd: () => {
        if (this.disposed) return;
        this.playing.value = false;
        this.pausedAtTime = Date.now();
        this.flushSessionSave();
      },
    });

    const stopWpmEffect = effect(() => {
      const configuredWpm = this.settings.value.wpm;
      if (!this.targetRampActive.value) {
        this.effectiveWpm.value = configuredWpm;
      }
    });
    this.cleanupCallbacks.push(stopWpmEffect);

    const detachBlur = attachAutoPauseListeners(() => {
      if (this.settings.value.autoPauseOnBlur && this.playing.value) {
        this.pause();
      }
    });
    this.cleanupCallbacks.push(detachBlur);
  }

  async loadDocument(doc: NovaDocument, initialIndex?: number): Promise<void> {
    this.pause();
    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;
    this.targetRampActive.value = false;
    this.effectiveWpm.value = this.settings.value.wpm;
    this.doc.value = doc;
    this.readingPosition.value = null;

    let restoredIndex = 0;
    let restoredMode: ReaderMode = this.settings.value.defaultMode;

    if (initialIndex !== undefined) {
      restoredIndex = initialIndex;
    } else {
      try {
        const session = await storageClient.getSession(doc.id);
        if (session) {
          restoredIndex = session.tokenIndex;
          restoredMode = session.mode;
        }
      } catch {
        // Ignore storage errors and start at token 0
      }
    }

    try {
      this.highlights.value = await storageClient.getHighlights(doc.id);
    } catch {
      this.highlights.value = [];
    }

    this.mode.value = restoredMode;

    if (doc.tokens.length === 0) {
      this.currentIndex.value = 0;
    } else {
      const clamped = Math.max(0, Math.min(doc.tokens.length - 1, restoredIndex));
      const readable = nextReadableIndex(doc, clamped, this.readFilter());
      this.currentIndex.value =
        readable < doc.tokens.length
          ? readable
          : prevReadableIndex(doc, clamped, this.readFilter());
    }

    this.pausedAtTime = 0;
    this.rampWordsRemaining = 0;
  }

  /**
   * @param opts.resumeHoldMs Hold the current word at most this long before advancing
   *   (counted from the call), instead of its full ramped duration. Used when resuming a
   *   pause-in-place, where the word was already on screen.
   */
  play(opts?: { resumeHoldMs?: number }): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0 || this.playing.value || this.disposed) return;
    this.firstTickHoldMs = opts?.resumeHoldMs ?? null;

    this.activeMediaBlock.value = null;

    // Reader mode is self-paced; starting playback hands over to the paced mode used
    // last (Guided unless another one was used since).
    if (this.mode.value === 'prose') {
      // Start from wherever the reader was most recently: scrolling sets a reading
      // position, while moving the focus line clears it.
      const rp = this.readingPosition.value;
      if (rp !== null) this.currentIndex.value = rp;
      this.readingPosition.value = null;
      const paced = this.settings.value.lastPacedMode;
      this.mode.value = paced === 'rsvp' || paced === 'split' ? paced : 'guided';
    }

    if (this.currentIndex.value >= d.tokens.length) {
      this.currentIndex.value = 0;
    }

    const startIdx = nextReadableIndex(d, this.currentIndex.value, this.readFilter());
    if (startIdx >= d.tokens.length) {
      this.currentIndex.value = 0;
    } else {
      this.currentIndex.value = startIdx;
    }

    const s = this.settings.value;
    const pauseMs = this.pausedAtTime > 0 ? Date.now() - this.pausedAtTime : Infinity;
    if (pauseMs <= s.resumeQuickMs) {
      this.currentRampFraction = s.resumeQuickFraction;
    } else if (pauseMs <= s.resumeMediumMs) {
      this.currentRampFraction = s.resumeMediumFraction;
    } else {
      this.currentRampFraction = s.rampUpStartFraction;
    }
    this.rampWordsRemaining = s.rampUpWords;
    this.playing.value = true;

    if (s.ttsEnabled) {
      this.tts.start(d, this.currentIndex.value, s.ttsRate, s.ttsVoiceURI, s.skipCitations);
    } else {
      this.firstTickPending = true;
      this.scheduler.start(() => this.onSchedulerTick());
    }
  }

  pause(): void {
    const wasPlaying = this.playing.value;
    this.playing.value = false;
    this.firstTickPending = false;
    this.scheduler.stop();
    if (this.tts.active) {
      this.tts.stop();
    }
    if (wasPlaying) {
      this.pausedAtTime = Date.now();
      this.flushSessionSave();
    }
  }

  togglePause(): void {
    if (this.playing.value) {
      this.pause();
    } else {
      this.play();
    }
  }

  setReadingPosition(index: number): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    const clamped = Math.max(0, Math.min(d.tokens.length - 1, Math.round(index)));
    if (this.readingPosition.value === clamped) return;
    this.readingPosition.value = clamped;
    this.scheduleSessionSave();
  }

  setMode(mode: ReaderMode): void {
    // Remember the paced mode in use (also the one being left for Reader, which may
    // have come from the default or a restored session rather than from here).
    const previous = this.mode.value;
    const paced = mode !== 'prose' ? mode : previous !== 'prose' ? previous : null;
    if (paced && paced !== this.settings.value.lastPacedMode) {
      updateSettings({ lastPacedMode: paced });
    }
    this.mode.value = mode;
    if (mode === 'prose' && this.playing.value) {
      this.pause();
    }
    this.scheduleSessionSave();
  }

  seekToToken(index: number): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;

    const clamped = Math.max(0, Math.min(d.tokens.length - 1, Math.round(index)));
    let target = nextReadableIndex(d, clamped, this.readFilter());
    if (target >= d.tokens.length) {
      target = prevReadableIndex(d, clamped, this.readFilter());
    }
    this.currentIndex.value = target;
    this.readingPosition.value = null;
    this.scheduleSessionSave();

    if (this.playing.value) {
      if (this.settings.value.ttsEnabled) {
        this.tts.start(
          d,
          target,
          this.settings.value.ttsRate,
          this.settings.value.ttsVoiceURI,
          this.settings.value.skipCitations,
        );
      } else {
        this.firstTickPending = true;
        this.scheduler.start(() => this.onSchedulerTick());
      }
    }
  }

  stepWord(delta: -1 | 1): void {
    if (this.playing.value) this.pause();
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;

    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;
    const s = this.settings.value;
    const cur = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));

    let target: number;
    if (delta === 1) {
      const chunk = s.chunkSize > 1 ? this.activeChunk.value : null;
      const baseNext = chunk ? chunk.endToken : cur + 1;
      const next = nextReadableIndex(d, baseNext, this.readFilter());
      target = next < d.tokens.length ? next : prevReadableIndex(d, d.tokens.length - 1, this.readFilter());
    } else {
      const chunk = s.chunkSize > 1 ? this.activeChunk.value : null;
      const basePrev = chunk ? chunk.startToken - 1 : cur - 1;
      const prev = prevReadableIndex(d, Math.max(0, basePrev), this.readFilter());
      if (s.chunkSize > 1) {
        const pool = s.chunkSize === 2 ? d.chunks2 : d.chunks3;
        const prevChunk = findChunkAt(pool, prev);
        target = prevChunk ? prevChunk.startToken : prev;
      } else {
        target = prev;
      }
    }

    this.currentIndex.value = Math.max(0, Math.min(d.tokens.length - 1, target));
    this.scheduleSessionSave();
  }

  stepParagraph(delta: -1 | 1): void {
    if (this.playing.value) this.pause();
    const d = this.doc.value;
    if (!d || d.tokens.length === 0 || d.blocks.length === 0) return;

    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;
    const s = this.settings.value;
    const cur = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const currentToken = d.tokens[cur];
    const bIdx = Math.max(0, findBlockIndexById(d, currentToken.blockId));

    if (delta === -1) {
      const currBlockFirst = getBlockFirstReadableToken(d, d.blocks[bIdx], s.skipCitations);
      if (currBlockFirst >= 0 && cur > currBlockFirst) {
        this.currentIndex.value = currBlockFirst;
      } else {
        let found = -1;
        for (let i = bIdx - 1; i >= 0; i--) {
          const first = getBlockFirstReadableToken(d, d.blocks[i], s.skipCitations);
          if (first >= 0) {
            found = first;
            break;
          }
        }
        if (found >= 0) {
          this.currentIndex.value = found;
        } else if (currBlockFirst >= 0) {
          this.currentIndex.value = currBlockFirst;
        }
      }
    } else {
      let found = -1;
      for (let i = bIdx + 1; i < d.blocks.length; i++) {
        const first = getBlockFirstReadableToken(d, d.blocks[i], s.skipCitations);
        if (first >= 0) {
          found = first;
          break;
        }
      }
      if (found >= 0) {
        this.currentIndex.value = found;
      } else {
        this.currentIndex.value = prevReadableIndex(d, d.tokens.length - 1, this.readFilter());
      }
    }

    this.scheduleSessionSave();
  }

  rewindSentence(): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;

    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;

    const s = this.settings.value;
    const idx = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const tok = d.tokens[idx];
    const sentId = tok.sentenceId;
    const sentStart = d.sentenceStarts[sentId] ?? 0;
    const sentEnd =
      sentId + 1 < d.sentenceStarts.length ? d.sentenceStarts[sentId + 1] : d.tokens.length;
    const sentLen = sentEnd - sentStart;
    const offsetInSentence = idx - sentStart;

    let rawTarget: number;
    if (offsetInSentence < 3 && sentId > 0) {
      rawTarget = d.sentenceStarts[sentId - 1] ?? 0;
    } else if (sentLen > 25 && offsetInSentence >= 3) {
      rawTarget = Math.max(sentStart, idx - 12);
    } else {
      rawTarget = sentStart;
    }

    let target = nextReadableIndex(d, rawTarget, this.readFilter());
    if (target >= d.tokens.length) {
      target = prevReadableIndex(d, rawTarget, this.readFilter());
    }

    this.currentIndex.value = target;

    // Reset gentle ramp-up for post-rewind resumption
    this.currentRampFraction = s.resumeMediumFraction;
    this.rampWordsRemaining = s.rampUpWords;
    this.pausedAtTime = Date.now();
    this.scheduleSessionSave();

    if (this.playing.value) {
      if (s.ttsEnabled) {
        this.tts.start(d, target, s.ttsRate, s.ttsVoiceURI, s.skipCitations);
      } else {
        this.firstTickPending = true;
        this.scheduler.start(() => this.onSchedulerTick());
      }
    }
  }

  adjustSpeed(deltaWpm: number): void {
    const current = this.effectiveWpm.value;
    const nextWpm = Math.max(50, Math.min(1500, Math.round(current + deltaWpm)));
    this.effectiveWpm.value = nextWpm;

    if (this.targetRampActive.value) {
      if (this.settings.value.targetWpm > nextWpm) {
        this.initTargetRamp();
      }
    } else {
      updateSettings({ wpm: nextWpm });
    }

    if (this.playing.value && !this.settings.value.ttsEnabled && this.doc.value) {
      const delay = this.computeCurrentUnitDelay(this.doc.value, this.currentIndex.value);
      this.scheduler.reschedule(delay);
    }
  }

  toggleTargetRamp(): void {
    const target = this.settings.value.targetWpm;
    if (!target || target <= 0) return;

    const next = !this.targetRampActive.value;
    this.targetRampActive.value = next;
    if (next) {
      this.initTargetRamp();
    }
  }

  toggleSkipCitations(): void {
    updateSettings({ skipCitations: !this.settings.value.skipCitations });
  }

  toggleTts(): void {
    const next = !this.settings.value.ttsEnabled;
    updateSettings({ ttsEnabled: next });

    if (this.playing.value && this.doc.value) {
      const s = this.settings.value;
      if (next) {
        this.scheduler.stop();
        this.tts.start(this.doc.value, this.currentIndex.value, s.ttsRate, s.ttsVoiceURI, s.skipCitations);
      } else {
        this.tts.stop();
        this.firstTickPending = true;
        this.scheduler.start(() => this.onSchedulerTick());
      }
    }
  }

  getRangeDurationMs(startToken: number, endToken: number): number {
    const p = this.prefixMs.value;
    if (p.length <= 1) return 0;
    const start = Math.max(0, Math.min(p.length - 1, startToken));
    const end = Math.max(start, Math.min(p.length - 1, endToken));
    return Math.max(0, p[end] - p[start]);
  }

  async bookmarkCurrentSentence(): Promise<ArticleHighlight | null> {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return null;
    const idx = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const sentId = d.tokens[idx].sentenceId;
    const startToken = d.sentenceStarts[sentId] ?? 0;
    const nextSentStart =
      sentId + 1 < d.sentenceStarts.length ? d.sentenceStarts[sentId + 1] : d.tokens.length;
    const endToken = Math.max(startToken, nextSentStart - 1);
    return this.addHighlightRange(startToken, endToken);
  }

  async addHighlightRange(
    startToken: number,
    endToken: number,
    note?: string,
  ): Promise<ArticleHighlight | null> {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return null;

    const start = Math.max(0, Math.min(d.tokens.length - 1, startToken));
    const end = Math.max(start, Math.min(d.tokens.length - 1, endToken));

    let text = '';
    for (let i = start; i <= end; i++) {
      const tok = d.tokens[i];
      if (tok.flags & TokenFlag.InspectableMedia) continue;
      if (text.length > 0) {
        const prev = d.tokens[i - 1];
        if (!prev || (prev.continuation !== '-' && prev.continuation !== '/')) {
          text += ' ';
        }
      }
      text += tok.display;
    }

    const headingIdx = d.tokens[start]?.headingIndex ?? -1;
    const headingTitle =
      headingIdx >= 0 && d.headings[headingIdx] ? d.headings[headingIdx].title : undefined;

    const highlight: ArticleHighlight = {
      id: `${d.id}:${start}:${end}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
      docId: d.id,
      startToken: start,
      endToken: end,
      text: text.trim(),
      headingTitle,
      note,
      createdAt: Date.now(),
    };

    await storageClient.saveHighlight(highlight);
    this.highlights.value = [...this.highlights.value, highlight].sort(
      (a, b) => a.startToken - b.startToken || a.createdAt - b.createdAt,
    );
    return highlight;
  }

  async removeHighlight(id: string): Promise<void> {
    await storageClient.deleteHighlight(id);
    this.highlights.value = this.highlights.value.filter((h) => h.id !== id);
  }

  exportHighlightsMarkdown(): string {
    const d = this.doc.value;
    if (!d) return '';
    return exportHighlightsToMarkdown(d, this.highlights.value);
  }

  dismissMediaCard(advance = false): void {
    this.activeMediaBlock.value = null;
    if (advance && this.doc.value) {
      const d = this.doc.value;
      const cur = this.currentIndex.value;
      // If we are still sitting on the media token (e.g. trailing media at end of doc), avoid re-triggering it
      if (cur < d.tokens.length && (d.tokens[cur].flags & TokenFlag.InspectableMedia)) {
        if (cur + 1 >= d.tokens.length) {
          return;
        }
        this.currentIndex.value = nextReadableIndex(d, cur + 1, this.readFilter());
      }
      this.play();
    }
  }

  /** What stepping and playback skip: hidden citations and collapsed sections */
  private readFilter(): ReadFilter {
    return { skipCitations: this.settings.value.skipCitations, hidden: this.hiddenSections.value };
  }

  registerViewAnchorProvider(fn: (() => ViewAnchor | null) | null): void {
    this.viewAnchorProvider = fn;
  }

  /** Foundations stub: view-only jumps arrive with the engine stream */
  peek(_token: number, _reason: JumpReason, _opts?: { endToken?: number; fromToken?: number }): void {
    void this.viewAnchorProvider;
  }

  /** Foundations stub: behaves like seekToToken until peek exists */
  navigate(token: number, _reason: JumpReason): void {
    this.seekToToken(token);
  }

  /** Foundations stub */
  goBack(): BackEntry | null {
    return null;
  }

  expandSection(id: string): void {
    if (this.expandedSections.value.has(id)) return;
    this.expandedSections.value = new Set([...this.expandedSections.value, id]);
  }

  collapseSection(id: string): void {
    if (!this.expandedSections.value.has(id)) return;
    const next = new Set(this.expandedSections.value);
    next.delete(id);
    this.expandedSections.value = next;
  }

  /** Foundations stub: reading a collapsed section arrives with the engine stream */
  playSection(_id: string): void {
    this.sectionPrompt.value = null;
  }

  dismissSectionPrompt(): void {
    this.sectionPrompt.value = null;
  }

  signalFlash(kind: FlashKind, source: 'key' | 'pointer'): void {
    this.flashSeq += 1;
    this._flash.value = { seq: this.flashSeq, kind, source };
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    if (this.sessionSaveTimer !== null) {
      clearTimeout(this.sessionSaveTimer);
      this.sessionSaveTimer = null;
    }
    this.flushSessionSave();
    while (this.cleanupCallbacks.length > 0) {
      const fn = this.cleanupCallbacks.pop();
      fn?.();
    }
  }

  private initTargetRamp(): void {
    this.targetRampStartWpm = this.effectiveWpm.value;
    this.targetRampWordsPlayed = 0;
    const target = this.settings.value.targetWpm;
    const avgWpm = (this.targetRampStartWpm + target) / 2;
    this.targetRampTotalWords = Math.max(1, avgWpm * this.settings.value.targetWpmRampMinutes);
  }

  private applyTargetRamp(wordsAdvanced: number): void {
    if (!this.targetRampActive.value) return;
    const target = this.settings.value.targetWpm;
    if (!target || target <= 0) return;
    if (this.effectiveWpm.value >= target) {
      this.effectiveWpm.value = target;
      return;
    }
    this.targetRampWordsPlayed += wordsAdvanced;
    const t = Math.min(this.targetRampWordsPlayed / this.targetRampTotalWords, 1);
    const eased = logisticEase(t);
    const nextWpm = Math.round(
      this.targetRampStartWpm + (target - this.targetRampStartWpm) * eased,
    );
    this.effectiveWpm.value = Math.min(nextWpm, target);
  }

  private computeCurrentUnitDelay(doc: NovaDocument, index: number): number {
    const s = this.settings.value;
    const wpm = this.effectiveWpm.value;
    const tok = doc.tokens[index];
    if (!tok) return 0;

    if (tok.flags & TokenFlag.InspectableMedia) {
      const block = findBlockById(doc, tok.blockId);
      if (block && getMediaPolicy(block, s) === 'brief-prose') {
        const base = 60000 / Math.max(10, wpm);
        return base * s.paragraphDelayMultiplier * 2.5;
      }
    }

    let delay = 0;
    let wordsInUnit = 1;

    if (s.chunkSize === 2 || s.chunkSize === 3) {
      const pool = s.chunkSize === 2 ? doc.chunks2 : doc.chunks3;
      const chunk = findChunkAt(pool, index);
      if (chunk) {
        const synergy = s.chunkSize === 2 ? 0.92 : 0.87;
        for (let k = chunk.startToken; k < chunk.endToken && k < doc.tokens.length; k++) {
          delay += getTokenDelayMs(doc, k, s, wpm) * synergy;
        }
        wordsInUnit = Math.max(1, chunk.endToken - chunk.startToken);
      } else {
        delay = getTokenDelayMs(doc, index, s, wpm);
      }
    } else {
      delay = getTokenDelayMs(doc, index, s, wpm);
    }

    if (this.rampWordsRemaining > 0 && s.rampUpWords > 0) {
      const progress = 1 - this.rampWordsRemaining / s.rampUpWords;
      const speedFraction =
        this.currentRampFraction + (1 - this.currentRampFraction) * progress;
      delay = delay / Math.max(0.1, speedFraction);
      this.rampWordsRemaining = Math.max(0, this.rampWordsRemaining - wordsInUnit);
    }

    return delay;
  }

  private onSchedulerTick(): number | null {
    const d = this.doc.value;
    const s = this.settings.value;
    if (!d || d.tokens.length === 0 || !this.playing.value) {
      return null;
    }

    let idx = this.currentIndex.value;

    if (this.firstTickPending) {
      this.firstTickPending = false;
      idx = nextReadableIndex(d, idx, this.readFilter());
    } else {
      const prevChunk = s.chunkSize > 1 ? this.activeChunk.value : null;
      const stepEnd = prevChunk && prevChunk.startToken <= idx && idx < prevChunk.endToken
        ? prevChunk.endToken
        : idx + 1;
      idx = nextReadableIndex(d, stepEnd, this.readFilter());
    }

    // Handle media tokens during RSVP / Split playback
    const checkMedia = this.mode.value === 'rsvp' || this.mode.value === 'split';
    while (idx < d.tokens.length) {
      const tok = d.tokens[idx];
      if (checkMedia && (tok.flags & TokenFlag.InspectableMedia)) {
        const block = findBlockById(d, tok.blockId);
        const policy = block ? getMediaPolicy(block, s) : 'skip';
        if (policy === 'skip') {
          idx = nextReadableIndex(d, idx + 1, this.readFilter());
          continue;
        }
        if (policy === 'pause-card' && block && this.lastDismissedMediaToken !== idx) {
          this.lastDismissedMediaToken = idx;
          this.activeMediaBlock.value = block;
          const afterMedia = nextReadableIndex(d, idx + 1, this.readFilter());
          this.currentIndex.value =
            afterMedia < d.tokens.length ? afterMedia : idx;
          this.pause();
          return null;
        }
      }
      break;
    }

    if (idx >= d.tokens.length) {
      this.currentIndex.value = prevReadableIndex(d, d.tokens.length - 1, this.readFilter());
      this.pause();
      return null;
    }

    this.lastDismissedMediaToken = null;
    this.currentIndex.value = idx;
    this.scheduleSessionSave();

    let delay = this.computeCurrentUnitDelay(d, idx);
    if (this.firstTickHoldMs !== null) {
      delay = Math.min(delay, this.firstTickHoldMs);
      this.firstTickHoldMs = null;
    }
    const activeChunk = this.activeChunk.value;
    const wordsCount = activeChunk ? activeChunk.endToken - activeChunk.startToken : 1;
    this.applyTargetRamp(wordsCount);

    return delay;
  }

  private scheduleSessionSave(): void {
    this.sessionDirty = true;
    if (this.sessionSaveTimer !== null) {
      clearTimeout(this.sessionSaveTimer);
    }
    this.sessionSaveTimer = setTimeout(() => {
      this.sessionSaveTimer = null;
      this.flushSessionSave();
    }, SESSION_SAVE_DEBOUNCE_MS);
  }

  private flushSessionSave(): void {
    if (!this.sessionDirty) return;
    const d = this.doc.value;
    if (!d) return;
    this.sessionDirty = false;
    void storageClient
      .saveSession({
        docId: d.id,
        url: d.meta.url,
        title: d.meta.title,
        tokenIndex: this.displayIndex.value,
        totalTokens: d.tokens.length,
        mode: this.mode.value,
        updatedAt: Date.now(),
      })
      .catch(() => undefined);
  }
}
