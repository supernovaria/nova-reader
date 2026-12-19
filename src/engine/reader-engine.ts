import { computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import { blinkNudgeTotalMs } from '../shared/blink';
import { resumeEase } from '../shared/resume-ease';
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
import {
  buildDelayPrefix,
  getTokenDelayMs,
  logisticEase,
  prefixMsAt,
  TIMING_SETTING_KEYS,
  timingSettingsKey,
  type DelayPrefix,
  type TimingSettings,
} from './timing';
import { createTtsController, type TtsController } from './tts-controller';
import { completionTier, isFairShareRead, ReadTracker } from './read-tracker';
import { findBackSections, isPlausibleBackMatter, sectionAt } from './sections';
import { dayKey, sendStatsDelta } from '../storage/stats-store';

/** Idle (scrolling, seeking while paused): the session is written this long after the last change */
const SESSION_SAVE_DEBOUNCE_MS = 400;
/** Playing: the session is written at least this often (a throttle, not a debounce) */
export const SESSION_SAVE_PLAYING_MS = 4000;
/** Statistics are reported to the background this often while reading */
const STATS_FLUSH_MS = 5000;
const MAX_BACK_STACK = 50;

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

/** First token of the block that is read (-1: none, or the block is in a collapsed section) */
function getBlockFirstReadableToken(doc: NovaDocument, block: Block, f: ReadFilter): number {
  if (
    block.type === 'figure' ||
    block.type === 'code-block' ||
    block.type === 'table' ||
    block.type === 'math-block'
  ) {
    return hiddenSectionAt(f, block.tokenIndex) ? -1 : block.tokenIndex;
  }
  if (block.startToken >= block.endToken) return -1;
  if (hiddenSectionAt(f, block.startToken)) return -1;
  for (let i = block.startToken; i < block.endToken && i < doc.tokens.length; i++) {
    if (f.skipCitations && (doc.tokens[i].flags & TokenFlag.Citation)) {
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

/** First back-matter heading, as a token index (see isPlausibleBackMatter for what counts). */
export function findBackMatterStart(d: NovaDocument): number | null {
  for (let i = 0; i < d.headings.length; i++) {
    const h = d.headings[i];
    if (!BACK_MATTER_RE.test(h.title.trim())) continue;
    if (isPlausibleBackMatter(d, i)) return h.startToken;
  }
  return null;
}


/**
 * The token range of the section under the heading starting at `headingToken`: up to the
 * next heading of the same or a higher level (subsections included). Null if no heading
 * starts there.
 */
function unreadRangeOf(doc: NovaDocument, headingToken: number): [number, number] | null {
  const hs = doc.headings;
  const i = hs.findIndex((h) => h.startToken === headingToken);
  if (i < 0) return null;
  const level = hs[i].level;
  let end = doc.tokens.length;
  for (let j = i + 1; j < hs.length; j++) {
    if (hs[j].level <= level) {
      end = hs[j].startToken;
      break;
    }
  }
  return end > headingToken ? [headingToken, end] : null;
}

function inRanges(ranges: ReadonlyArray<readonly [number, number]>, i: number): boolean {
  for (const [a, b] of ranges) {
    if (i < a) return false;
    if (i < b) return true;
  }
  return false;
}

/** The chooser waits at most this long for the finishing celebration (ms) */
const COMPLETION_PROMPT_FALLBACK_MS = 3200;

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

  /** Only the settings a delay depends on; the same object while none of them changes */
  private lastTimingKey = '';
  private lastTimingSettings: TimingSettings | null = null;
  private readonly timingSettings = computed<TimingSettings>(() => {
    const s = this.settings.value;
    const key = timingSettingsKey(s);
    if (this.lastTimingSettings && key === this.lastTimingKey) return this.lastTimingSettings;
    const picked = {} as Record<string, unknown>;
    for (const k of TIMING_SETTING_KEYS) picked[k] = s[k];
    this.lastTimingKey = key;
    this.lastTimingSettings = picked as unknown as TimingSettings;
    return this.lastTimingSettings;
  });

  /** Per-token delay coefficients, summed: rebuilt per document / timing settings, not per WPM */
  private readonly delayPrefix = computed<DelayPrefix | null>(() => {
    const d = this.doc.value;
    const s = this.timingSettings.value;
    if (!d || d.tokens.length === 0) return null;
    return buildDelayPrefix(d, s);
  });

  /** Milliseconds from the start to token `index` (clamped) at the current speed */
  private msAt(index: number): number {
    const prefix = this.delayPrefix.value;
    if (!prefix) return 0;
    return prefixMsAt(prefix, index, this.effectiveWpm.value);
  }

  private tokenCount(): number {
    return this.delayPrefix.value ? this.delayPrefix.value.perBase.length - 1 : 0;
  }

  readonly totalMs = computed<number>(() => this.msAt(this.tokenCount()));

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

  // ---- sections marked unread ----
  private readonly _unreadSections = signal<ReadonlySet<number>>(new Set());
  readonly unreadSections: ReadonlySignal<ReadonlySet<number>> = this._unreadSections;

  readonly unreadRanges = computed<ReadonlyArray<readonly [number, number]>>(() => {
    const d = this.doc.value;
    const keys = this._unreadSections.value;
    if (!d || keys.size === 0) return [];
    const ranges: [number, number][] = [];
    for (const k of keys) {
      const r = unreadRangeOf(d, k);
      if (r) ranges.push(r);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of ranges) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    return merged;
  });

  readonly remainingMs = computed<number>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return 0;
    const end = this.bodyEndToken.value;
    const idx = Math.max(0, Math.min(end, this.displayIndex.value));
    let ms = this.msAt(end) - this.msAt(idx);
    // Sections marked unread ahead are skipped: not part of what is left
    for (const [a, b] of this.unreadRanges.value) {
      const lo = Math.max(a, idx);
      const hi = Math.min(b, end);
      if (hi > lo) ms -= this.msAt(hi) - this.msAt(lo);
    }
    return Math.max(0, ms);
  });

  readonly progressRatio = computed<number>(() => {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return 0;
    const end = this.bodyEndToken.value;
    const total = this.msAt(end);
    const idx = Math.max(0, Math.min(end, this.displayIndex.value));
    if (total > 0) return Math.max(0, Math.min(1, this.msAt(idx) / total));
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

  // ---- back-step on resume ----
  /** The cursor was moved by hand since the last pause (no back-step then) */
  private movedWhilePaused = false;

  // ---- view-only jumps ----
  private viewSeq = 0;
  /** After a peek the reading position ignores programmatic scrolling */
  private readingPositionFrozen = false;
  /** A run of search steps or a progress-bar drag shares one Go back entry */
  private jumpRun: JumpReason | null = null;

  // ---- nudges ----
  private nudgeSeq = 0;
  /** When the current stretch of unbroken play began (blink nudge clock) */
  private blinkClockStart = 0;
  /** A blink is due after the word on screen: extra ms to hold it */
  private pendingBlinkMs = 0;
  /** Active paced reading since the last rest */
  private restActiveMs = 0;
  private restDue = false;
  private resting = false;
  private playStartedAt = 0;

  // ---- statistics ----
  private readonly tracker = new ReadTracker();
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private completionSeq = 0;
  private finishedThisSitting = false;
  private finishedReported = false;
  /** Where this sitting started (the restored position): a finish needs a fair share of the words from here to the end */
  private sittingStartIndex = 0;
  /**
   * The chooser waiting for the finishing celebration to end (it is about what was read,
   * so it plays first): raised by completionShown(), or by a fallback timer.
   */
  private pendingPrompt: number | null = null;
  private pendingPromptTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly _sectionPromptPending = signal(false);
  readonly sectionPromptPending: ReadonlySignal<boolean> = this._sectionPromptPending;
  /** Reader's end marker raises the chooser once per sitting */
  private readerEndPrompted = false;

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

    if (typeof document !== 'undefined') {
      const onVisibility = () => {
        if (!document.hidden) return;
        this.flushStats();
        // The tab may be closed or discarded from here on: write a pending position now
        this.clearSessionSaveTimer();
        this.flushSessionSave();
      };
      document.addEventListener('visibilitychange', onVisibility);
      this.cleanupCallbacks.push(() => document.removeEventListener('visibilitychange', onVisibility));
    }
    this.statsTimer = setInterval(() => {
      this.accrueActiveTime();
      this.flushStats();
    }, STATS_FLUSH_MS);
    this.cleanupCallbacks.push(() => {
      if (this.statsTimer !== null) clearInterval(this.statsTimer);
      this.statsTimer = null;
    });
  }

  async loadDocument(doc: NovaDocument, initialIndex?: number): Promise<void> {
    this.pause();
    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;
    this.targetRampActive.value = false;
    this.effectiveWpm.value = this.settings.value.wpm;
    this.flushStats();
    this.doc.value = doc;
    this.readingPosition.value = null;
    this.readingPositionFrozen = false;
    this.jumpRun = null;
    this._backStack.value = [];
    this._viewRequest.value = null;
    this._backSections.value = findBackSections(doc);
    this.expandedSections.value = new Set();
    this._activeSection.value = null;
    this.sectionPrompt.value = null;
    this.resting = false;
    this.restDue = false;
    this.pendingBlinkMs = 0;
    this._nudge.value = null;
    this.tracker.reset(doc.tokens.length);
    this._sitting.value = { words: 0, activeMs: 0 };
    this.completion.value = null;
    this.finishedThisSitting = false;
    this.finishedReported = false;
    this.clearPendingPrompt();
    this.readerEndPrompted = false;
    this._unreadSections.value = new Set();

    let restoredIndex = 0;
    let restoredMode: ReaderMode = this.settings.value.defaultMode;

    if (initialIndex !== undefined) {
      restoredIndex = initialIndex;
      try {
        const session = await storageClient.getSession(doc.id);
        if (session?.unread?.length) this._unreadSections.value = new Set(session.unread.filter((k) => unreadRangeOf(doc, k)));
      } catch {
        // no marks
      }
    } else {
      try {
        const session = await storageClient.getSession(doc.id);
        if (session) {
          restoredIndex = session.tokenIndex;
          restoredMode = session.mode;
        }
        if (session?.unread?.length) this._unreadSections.value = new Set(session.unread.filter((k) => unreadRangeOf(doc, k)));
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
      // A session saved inside a collapsed section reopens it there
      this.revealIfHidden(clamped);
      const readable = nextReadableIndex(doc, clamped, this.readFilter());
      this.currentIndex.value =
        readable < doc.tokens.length
          ? readable
          : prevReadableIndex(doc, clamped, this.readFilter());
    }

    this.sittingStartIndex = this.currentIndex.value;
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
    // The rest card ends only through finishRest (hold Space, or its countdown)
    if (this.resting) return;
    // During the finishing celebration Play skips ahead to the chooser instead of
    // starting again at the end of the text
    if (this.pendingPrompt !== null) {
      this.completionShown();
      return;
    }
    this.firstTickHoldMs = opts?.resumeHoldMs ?? null;
    this.readingPositionFrozen = false;
    this.jumpRun = null;
    if (this.sectionPrompt.value) this.sectionPrompt.value = null;

    this.activeMediaBlock.value = null;

    // Reader mode is self-paced; starting playback hands over to the paced mode used
    // last (Guided unless another one was used since).
    if (this.mode.value === 'prose') {
      // Start from wherever the reader was most recently: scrolling sets a reading
      // position, while moving the focus line clears it.
      const rp = this.readingPosition.value;
      if (rp !== null) this.currentIndex.value = rp;
      this.readingPosition.value = null;
      // Reading on from Reader: the reader chose the place, so no back-step
      this.movedWhilePaused = true;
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
    const ease = resumeEase(s);
    const pauseMs = this.pausedAtTime > 0 ? Date.now() - this.pausedAtTime : Infinity;
    if (
      s.backStepOnResume &&
      this.pausedAtTime > 0 &&
      !this.movedWhilePaused &&
      pauseMs >= ease.backStepMinPauseMs
    ) {
      const back = this.backStepTarget(d, this.currentIndex.value, ease.backStepWords);
      if (back !== this.currentIndex.value) {
        this.currentIndex.value = back;
        // A different word is on screen now: give it its full time
        this.firstTickHoldMs = null;
      }
    }
    this.movedWhilePaused = false;
    if (pauseMs <= ease.quickMs) {
      this.currentRampFraction = ease.quickFraction;
    } else if (pauseMs <= ease.mediumMs) {
      this.currentRampFraction = ease.mediumFraction;
    } else {
      this.currentRampFraction = s.rampUpStartFraction;
    }
    this.rampWordsRemaining = s.rampUpWords;
    this.playing.value = true;
    this.playStartedAt = Date.now();
    this.blinkClockStart = this.playStartedAt;
    this.pendingBlinkMs = 0;

    if (s.ttsEnabled) {
      this.tts.start(d, this.currentIndex.value, s.ttsRate, s.ttsVoiceURI, s.skipCitations);
    } else {
      this.firstTickPending = true;
      this.scheduler.start(() => this.onSchedulerTick());
    }
  }

  pause(): void {
    const wasPlaying = this.playing.value;
    if (wasPlaying) this.accrueActiveTime();
    this.playing.value = false;
    this.firstTickPending = false;
    this.pendingBlinkMs = 0;
    this.scheduler.stop();
    if (this.tts.active) {
      this.tts.stop();
    }
    if (wasPlaying) {
      this.pausedAtTime = Date.now();
      this.movedWhilePaused = false;
      this.flushSessionSave();
      this.flushStats();
    }
  }

  togglePause(): void {
    if (this.playing.value) {
      this.pause();
    } else {
      this.play();
    }
  }

  setReadingPosition(index: number, opts?: { user?: boolean }): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    if (this.readingPositionFrozen) {
      if (!opts?.user) return;
      this.readingPositionFrozen = false;
      this.jumpRun = null;
    }
    const clamped = Math.max(0, Math.min(d.tokens.length - 1, Math.round(index)));
    if (this.readingPosition.value === clamped) return;
    const previous = this.readingPosition.value ?? this.currentIndex.value;
    this.readingPosition.value = clamped;
    if (this.mode.value === 'prose' && clamped > previous) {
      this.recordRead(previous, clamped, 'scroll');
    }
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
    if (mode === 'prose' && this.resting) this.endRest();
    this.scheduleSessionSave();
  }

  seekToToken(index: number): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;

    const clamped = Math.max(0, Math.min(d.tokens.length - 1, Math.round(index)));
    // Going into a collapsed section opens it
    this.revealIfHidden(clamped);
    let target = nextReadableIndex(d, clamped, this.readFilter());
    if (target >= d.tokens.length) {
      target = prevReadableIndex(d, clamped, this.readFilter());
    }
    this.currentIndex.value = target;
    this.readingPosition.value = null;
    this.readingPositionFrozen = false;
    this.movedWhilePaused = true;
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
    this.movedWhilePaused = true;
    this.readingPositionFrozen = false;
    this.scheduleSessionSave();
  }

  stepParagraph(delta: -1 | 1): void {
    if (this.playing.value) this.pause();
    const d = this.doc.value;
    if (!d || d.tokens.length === 0 || d.blocks.length === 0) return;

    this.activeMediaBlock.value = null;
    this.lastDismissedMediaToken = null;
    const f = this.readFilter();
    const cur = Math.max(0, Math.min(d.tokens.length - 1, this.currentIndex.value));
    const currentToken = d.tokens[cur];
    const bIdx = Math.max(0, findBlockIndexById(d, currentToken.blockId));

    if (delta === -1) {
      const currBlockFirst = getBlockFirstReadableToken(d, d.blocks[bIdx], f);
      if (currBlockFirst >= 0 && cur > currBlockFirst) {
        this.currentIndex.value = currBlockFirst;
      } else {
        let found = -1;
        for (let i = bIdx - 1; i >= 0; i--) {
          const first = getBlockFirstReadableToken(d, d.blocks[i], f);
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
        const first = getBlockFirstReadableToken(d, d.blocks[i], f);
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

    this.movedWhilePaused = true;
    this.readingPositionFrozen = false;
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
    this.movedWhilePaused = true;
    this.readingPositionFrozen = false;

    // Reset gentle ramp-up for post-rewind resumption
    this.currentRampFraction = resumeEase(s).mediumFraction;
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
    const n = this.tokenCount();
    if (n === 0) return 0;
    const start = Math.max(0, Math.min(n, startToken));
    const end = Math.max(start, Math.min(n, endToken));
    return Math.max(0, this.msAt(end) - this.msAt(start));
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

  /** Where the view is now, for Go back */
  private currentViewAnchor(): ViewAnchor {
    const fromStage = this.viewAnchorProvider?.();
    if (fromStage) return fromStage;
    return { token: this.displayIndex.value, offsetPx: 0 };
  }

  private pushBack(entry: BackEntry): void {
    const top = this._backStack.value[this._backStack.value.length - 1];
    if (this.jumpRun && this.jumpRun === entry.reason && top?.reason === entry.reason) {
      // Same search or the same drag: Go back still returns to where it started
      return;
    }
    this.jumpRun = entry.reason === 'search' || entry.reason === 'progress' ? entry.reason : null;
    const next = [...this._backStack.value, entry];
    this._backStack.value = next.length > MAX_BACK_STACK ? next.slice(next.length - MAX_BACK_STACK) : next;
  }

  peek(token: number, reason: JumpReason, opts?: { endToken?: number; fromToken?: number }): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    const target = Math.max(0, Math.min(d.tokens.length - 1, Math.round(token)));
    this.revealIfHidden(target);
    this.pushBack({ anchor: this.currentViewAnchor(), reason, fromToken: opts?.fromToken });
    // The view moves; the line, the cursor and the reading position stay where they were
    this.readingPositionFrozen = true;
    this.viewSeq += 1;
    this._viewRequest.value = {
      seq: this.viewSeq,
      type: 'peek',
      token: target,
      endToken: opts?.endToken,
      flashToken: target,
    };
  }

  navigate(token: number, reason: JumpReason): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    if (this.mode.value === 'prose') {
      this.peek(token, reason);
      return;
    }
    this.pushBack({ anchor: this.currentViewAnchor(), reason, restoreIndex: this.currentIndex.value });
    this.seekToToken(token);
  }

  goBack(): BackEntry | null {
    const stack = this._backStack.value;
    const entry = stack[stack.length - 1];
    if (!entry) return null;
    this._backStack.value = stack.slice(0, -1);
    this.readingPositionFrozen = false;
    this.jumpRun = null;
    if (entry.restoreIndex !== undefined) {
      this.seekToToken(entry.restoreIndex);
    }
    if (this.mode.value === 'prose' || entry.restoreIndex === undefined) {
      this.viewSeq += 1;
      this._viewRequest.value = {
        seq: this.viewSeq,
        type: 'restore',
        token: entry.anchor.token,
        anchor: entry.anchor,
        flashToken: entry.fromToken,
      };
    }
    return entry;
  }

  landAt(token: number, opts?: { endToken?: number; backTo?: number }): void {
    const d = this.doc.value;
    if (!d || d.tokens.length === 0) return;
    if (this.mode.value !== 'prose') this.setMode('prose');
    const backTo = opts?.backTo;
    if (backTo !== undefined && backTo >= 0 && backTo < d.tokens.length) {
      const viewH = typeof window !== 'undefined' ? window.innerHeight : 0;
      this.pushBack({ anchor: { token: backTo, offsetPx: Math.round(viewH * 0.3) }, reason: 'phone', restoreIndex: backTo });
      this.jumpRun = null;
    }
    // Line focus there (opens a collapsed section that holds it); the reading position follows it
    this.seekToToken(token);
    const target = this.currentIndex.value;
    // The view goes there and flashes; the reading position stays on the line until you scroll
    this.readingPositionFrozen = true;
    this.viewSeq += 1;
    this._viewRequest.value = {
      seq: this.viewSeq,
      type: 'peek',
      token: target,
      endToken: Math.max(target, opts?.endToken ?? target),
      flashToken: target,
    };
  }

  /** Ends a run of search steps or a drag, so the next jump gets its own Go back entry */
  endJumpRun(): void {
    this.jumpRun = null;
  }

  /** Opens the collapsed section that contains `index`, if any */
  private revealIfHidden(index: number): void {
    const sec = sectionAt(this.hiddenSections.value, index);
    if (sec) this.expandSection(sec.id);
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

  /** Reads one collapsed section to its end; then the chooser returns, or Reader when none are left */
  playSection(id: string): void {
    const d = this.doc.value;
    const sec = this._backSections.value.find((x) => x.id === id);
    if (!d || !sec) return;
    this.sectionPrompt.value = null;
    if (this.playing.value) this.pause();
    // Read once, it stays open
    this.expandSection(id);
    this._activeSection.value = sec;
    if (this.mode.value === 'prose') {
      const paced = this.settings.value.lastPacedMode;
      this.mode.value = paced === 'rsvp' || paced === 'split' ? paced : 'guided';
    }
    this.seekToToken(sec.startToken);
    this.play();
  }

  dismissSectionPrompt(): void {
    const pending = this.pendingPrompt !== null;
    this.clearPendingPrompt();
    if (!this.sectionPrompt.value && !pending) return;
    this.sectionPrompt.value = null;
    this._activeSection.value = null;
    // Nothing more to play: back to reading at your own pace
    if (this.mode.value !== 'prose') this.setMode('prose');
  }

  /** The chooser listing what is still collapsed, the next one after `fromIndex` selected */
  private raiseSectionPrompt(fromIndex: number): boolean {
    const sections = [...this.hiddenSections.value].sort((a, b) => a.startToken - b.startToken);
    if (sections.length === 0) return false;
    const next = sections.findIndex((sec) => sec.startToken >= fromIndex);
    this.sectionPrompt.value = { sections, selected: next >= 0 ? next : 0 };
    return true;
  }

  toggleUnread(headingToken: number): void {
    const d = this.doc.value;
    if (!d) return;
    const range = unreadRangeOf(d, headingToken);
    if (!range) return;
    const next = new Set(this._unreadSections.value);
    if (next.has(headingToken)) {
      next.delete(headingToken);
    } else {
      next.add(headingToken);
      // Words already counted in it this sitting are taken back
      if (this.tracker.forget(range[0], range[1]) > 0) {
        this._sitting.value = { words: this.tracker.words, activeMs: this.tracker.activeMs };
        this.flushStats();
      }
    }
    this._unreadSections.value = next;
    this.scheduleSessionSave();
  }

  unreadSectionAt(index: number): number | null {
    const d = this.doc.value;
    if (!d) return null;
    let best: number | null = null;
    let bestStart = -1;
    for (const k of this._unreadSections.value) {
      const r = unreadRangeOf(d, k);
      if (r && index >= r[0] && index < r[1] && r[0] > bestStart) {
        best = k;
        bestStart = r[0];
      }
    }
    return best;
  }

  /** Playback ran out of readable text (or out of the section being read) */
  private onReachedEnd(lastIndex: number): void {
    const d = this.doc.value;
    if (!d) return;
    const section = this._activeSection.value;
    this.currentIndex.value = lastIndex;
    this.pause();
    const celebrating = this.markFinished();
    if (section) {
      this._activeSection.value = null;
      if (this.hiddenSections.value.length === 0) {
        this.setMode('prose');
        return;
      }
      this.queueSectionPrompt(section.endToken, celebrating);
      return;
    }
    this.queueSectionPrompt(lastIndex, celebrating);
  }

  reachedEnd(): void {
    const celebrating = this.markFinished();
    // Reader: reaching the end marker offers what is still collapsed, once per sitting
    if (this.mode.value === 'prose' && !this.readerEndPrompted && this.hiddenSections.value.length > 0) {
      this.readerEndPrompted = true;
      const d = this.doc.value;
      this.queueSectionPrompt(d ? this.bodyEndToken.value : 0, celebrating);
    }
  }

  /**
   * Sequencing at the end of the text: the finishing celebration plays first, then the
   * chooser appears (when the celebration ends, or at once when nothing is playing).
   */
  private queueSectionPrompt(fromIndex: number, celebrating: boolean): void {
    this.clearPendingPrompt();
    if (!celebrating) {
      this.raiseSectionPrompt(fromIndex);
      return;
    }
    this.pendingPrompt = fromIndex;
    this._sectionPromptPending.value = true;
    this.pendingPromptTimer = setTimeout(() => this.completionShown(), COMPLETION_PROMPT_FALLBACK_MS);
  }

  completionShown(): void {
    const from = this.pendingPrompt;
    this.clearPendingPrompt();
    if (from !== null && !this.disposed) this.raiseSectionPrompt(from);
  }

  private clearPendingPrompt(): void {
    this.pendingPrompt = null;
    this._sectionPromptPending.value = false;
    if (this.pendingPromptTimer) clearTimeout(this.pendingPromptTimer);
    this.pendingPromptTimer = null;
  }

  /**
   * Marks finishing the text once per sitting, scaled to the words read in it.
   * Returns whether a finishing effect is about to play.
   */
  private markFinished(): boolean {
    if (this.finishedThisSitting) return false;
    this.accrueActiveTime();
    const words = this.tracker.words;
    // Jumping to the end is not finishing: only a fair share of the words between where this
    // sitting started and the end counts (checked again on a later arrival at the end)
    if (this.settings.value.trackReadingStats && !isFairShareRead(words, this.wordsFromSittingStart())) {
      this.flushStats();
      return false;
    }
    this.finishedThisSitting = true;
    let celebrating = false;
    const s = this.settings.value;
    if (s.completionReward) {
      this.completionSeq += 1;
      const tier = completionTier(words);
      this.completion.value = { seq: this.completionSeq, words, tier };
      celebrating = tier > 0 && s.completionEffect !== 'off';
    }
    this.flushStats();
    return celebrating;
  }

  finishRest(_how: 'skipped' | 'completed'): void {
    if (!this.resting) return;
    this.endRest();
    this.play();
  }

  private endRest(): void {
    this.resting = false;
    this.restDue = false;
    this.restActiveMs = 0;
    if (this._nudge.value?.kind === 'rest') this._nudge.value = null;
  }

  private tryBlinkTimer: ReturnType<typeof setTimeout> | null = null;

  tryBlinkNudge(): void {
    if (this.resting) return;
    const s = this.settings.value;
    const total = blinkNudgeTotalMs(s);
    if (this.playing.value) {
      // Held at the next word boundary, like a scheduled blink
      this.pendingBlinkMs = total;
      return;
    }
    this.emitNudge('blink', total);
    const seq = this.nudgeSeq;
    if (this.tryBlinkTimer) clearTimeout(this.tryBlinkTimer);
    this.tryBlinkTimer = setTimeout(() => {
      this.tryBlinkTimer = null;
      if (this._nudge.value?.kind === 'blink' && this._nudge.value.seq === seq) this._nudge.value = null;
    }, total);
  }

  private emitNudge(kind: 'blink' | 'rest', holdMs: number): void {
    this.nudgeSeq += 1;
    this._nudge.value = { seq: this.nudgeSeq, kind, holdMs };
  }

  /** Steps `words` readable tokens back from `from`, never past the start of its block */
  private backStepTarget(d: NovaDocument, from: number, words: number): number {
    const tok = d.tokens[from];
    if (!tok) return from;
    const block = findBlockById(d, tok.blockId);
    const blockStart = block && 'startToken' in block ? block.startToken : from;
    const f = this.readFilter();
    let idx = from;
    for (let n = 0; n < words; n++) {
      if (idx - 1 < blockStart) break;
      const prev = prevReadableIndex(d, idx - 1, f);
      if (prev < blockStart || prev >= idx) break;
      idx = prev;
    }
    return idx;
  }

  // ---- statistics ----

  /** Whether token i counts as a word read (not media, a hidden citation, a collapsed or unread section) */
  private countedWordPredicate(d: NovaDocument): (i: number) => boolean {
    const f = this.readFilter();
    const isWord = (i: number) => {
      const flags = d.tokens[i]?.flags ?? 0;
      if (flags & TokenFlag.InspectableMedia) return false;
      if (f.skipCitations && (flags & TokenFlag.Citation)) return false;
      return hiddenSectionAt(f, i) === null;
    };
    const unread = this.unreadRanges.value;
    return unread.length === 0 ? isWord : (i: number) => isWord(i) && !inRanges(unread, i);
  }

  /** Main-text words from where this sitting started to the end of the main text */
  private wordsFromSittingStart(): number {
    const d = this.doc.value;
    if (!d) return 0;
    const isCounted = this.countedWordPredicate(d);
    const end = Math.min(d.tokens.length, this.bodyEndToken.value);
    let n = 0;
    for (let i = Math.max(0, this.sittingStartIndex); i < end; i++) if (isCounted(i)) n++;
    return n;
  }

  /** Counts tokens [from, to) as read (each token once per sitting) */
  private recordRead(from: number, to: number, source: 'paced' | 'scroll'): void {
    const d = this.doc.value;
    if (!d || !this.settings.value.trackReadingStats) return;
    const isCounted = this.countedWordPredicate(d);
    const added = this.tracker.advance(from, to, source, Date.now(), isCounted);
    if (added > 0 || source === 'scroll') {
      this._sitting.value = { words: this.tracker.words, activeMs: this.tracker.activeMs };
    }
  }

  /** Adds the paced reading time since the last call */
  private accrueActiveTime(): void {
    if (!this.playing.value || this.playStartedAt === 0) return;
    const now = Date.now();
    const ms = Math.max(0, now - this.playStartedAt);
    this.playStartedAt = now;
    this.restActiveMs += ms;
    if (this.settings.value.trackReadingStats) {
      this.tracker.addActiveMs(ms);
      this._sitting.value = { words: this.tracker.words, activeMs: this.tracker.activeMs };
    }
  }

  private flushStats(): void {
    if (!this.settings.value.trackReadingStats) return;
    const finished = this.finishedThisSitting && !this.finishedReported;
    const delta = this.tracker.takeDelta();
    if (delta.words <= 0 && delta.activeMs <= 0 && !finished) return;
    if (finished) this.finishedReported = true;
    sendStatsDelta({ day: dayKey(new Date()), words: delta.words, activeMs: delta.activeMs, finished });
  }

  signalFlash(kind: FlashKind, source: 'key' | 'pointer'): void {
    this.flashSeq += 1;
    this._flash.value = { seq: this.flashSeq, kind, source };
  }

  dispose(): void {
    this.disposed = true;
    this.clearPendingPrompt();
    this.pause();
    this.clearSessionSaveTimer();
    this.flushSessionSave();
    this.flushStats();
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

    // The word on screen ended a sentence and a blink is due: hold it while it fades
    if (this.pendingBlinkMs > 0) {
      const hold = this.pendingBlinkMs;
      this.pendingBlinkMs = 0;
      this.blinkClockStart = Date.now() + hold;
      this.emitNudge('blink', hold);
      return hold;
    }
    if (this._nudge.value?.kind === 'blink') this._nudge.value = null;
    // A rest is due after this paragraph: stop until the rest card is done
    if (this.restDue) {
      this.restDue = false;
      this.pause();
      this.resting = true;
      this.emitNudge('rest', s.restNudgeHoldToSkipMs);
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
          // Resuming after the card reads on; a back-step would go behind the figure
          this.movedWhilePaused = true;
          return null;
        }
      }
      break;
    }

    const section = this._activeSection.value;
    if (idx >= d.tokens.length || (section && idx >= section.endToken)) {
      const last = section
        ? prevReadableIndex(d, section.endToken - 1, this.readFilter())
        : prevReadableIndex(d, d.tokens.length - 1, this.readFilter());
      this.onReachedEnd(last);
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
    this.recordRead(idx, idx + wordsCount, 'paced');
    this.planNudges(d, activeChunk ? activeChunk.endToken - 1 : idx);

    return delay;
  }

  /** After the word ending at `lastShown`: is a blink (sentence end) or a rest (paragraph end) due? */
  private planNudges(d: NovaDocument, lastShown: number): void {
    const s = this.settings.value;
    const flags = d.tokens[lastShown]?.flags ?? 0;
    const now = Date.now();
    if (s.restNudge && (flags & TokenFlag.BlockEnd)) {
      this.accrueActiveTime();
      if (this.restActiveMs >= s.restNudgeIntervalMin * 60_000) {
        this.restDue = true;
        return;
      }
    }
    if (
      s.blinkNudge &&
      (flags & (TokenFlag.SentenceEnd | TokenFlag.BlockEnd)) &&
      now - this.blinkClockStart >= s.blinkNudgeIntervalSec * 1000
    ) {
      this.pendingBlinkMs = blinkNudgeTotalMs(s);
    }
  }

  /**
   * Playing: a throttle, so continuous playback writes the position at least every
   * SESSION_SAVE_PLAYING_MS (a pending timer is kept, not restarted every word). Idle:
   * a short debounce after the last change (scrolling, seeking while paused).
   */
  private scheduleSessionSave(): void {
    this.sessionDirty = true;
    if (this.playing.value) {
      if (this.sessionSaveTimer !== null) return;
      this.sessionSaveTimer = setTimeout(() => {
        this.sessionSaveTimer = null;
        this.flushSessionSave();
      }, SESSION_SAVE_PLAYING_MS);
      return;
    }
    this.clearSessionSaveTimer();
    this.sessionSaveTimer = setTimeout(() => {
      this.sessionSaveTimer = null;
      this.flushSessionSave();
    }, SESSION_SAVE_DEBOUNCE_MS);
  }

  private clearSessionSaveTimer(): void {
    if (this.sessionSaveTimer !== null) {
      clearTimeout(this.sessionSaveTimer);
      this.sessionSaveTimer = null;
    }
  }

  /**
   * Write the reading session now, whether or not it changed, and resolve once it is
   * stored: for leaving the page (the web reader's "Show on page" navigates this tab away).
   */
  saveSessionNow(): Promise<void> {
    this.clearSessionSaveTimer();
    this.sessionDirty = true;
    return this.flushSessionSave();
  }

  private flushSessionSave(): Promise<void> {
    if (!this.sessionDirty) return Promise.resolve();
    const d = this.doc.value;
    if (!d) return Promise.resolve();
    this.sessionDirty = false;
    return storageClient
      .saveSession({
        docId: d.id,
        url: d.meta.url,
        title: d.meta.title,
        tokenIndex: this.displayIndex.value,
        totalTokens: d.tokens.length,
        mode: this.mode.value,
        updatedAt: Date.now(),
        unread: [...this._unreadSections.value].sort((x, y) => x - y),
      })
      .catch(() => undefined);
  }
}
