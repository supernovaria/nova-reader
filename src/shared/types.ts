import type { ReadonlySignal, Signal } from '@preact/signals';
import type { FlashKind } from './actions';
import type { NovaSettings } from './settings';

export type { FlashKind } from './actions';

// Use `as const` object (NEVER `const enum`, which breaks esbuild isolatedModules)
export const TokenFlag = {
  None:             0,
  Bold:             1 << 0,
  Italic:           1 << 1,
  Code:             1 << 2,
  Strike:           1 << 3,
  Sup:              1 << 4,
  Sub:              1 << 5,
  Citation:         1 << 6,
  PairedDash:       1 << 7,
  SentenceEnd:      1 << 8,
  ClauseEnd:        1 << 9,
  BlockEnd:         1 << 10,
  HeadingWord:      1 << 11,
  InspectableMedia: 1 << 12,
  /** Inline formula: raw/display hold its linear form; doc.math has the MathML */
  Math:             1 << 13,
} as const;
export type TokenFlagMask = number;

export type ReaderMode = 'rsvp' | 'guided' | 'split' | 'prose';
export type ReaderSurface = 'overlay' | 'window' | 'tab' | 'sidepanel';
export type ThemeChoice = 'system' | 'light' | 'sepia' | 'dark' | 'oled' | 'custom';
export type ResolvedTheme = 'light' | 'sepia' | 'dark' | 'oled';
export type MediaPolicy = 'pause-card' | 'brief-prose' | 'skip';
export type SourceType = 'webpage' | 'selection' | 'paste' | 'pdf' | 'epub' | 'markdown';

export interface InlineSpan {
  text: string;
  flags: TokenFlagMask;       // Bold | Italic | Code | Strike | Sup | Sub
  linkUrl?: string;
  footnoteId?: string;
}

export interface FootnoteDef {
  id: string;
  label: string;
  text: string;
}

/** Pre-tokenization block emitted by WP-2A (HTML/EPUB) and WP-2B (Markdown/PDF) ingestors */
export type RawBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineSpan[] }
  | { type: 'paragraph' | 'blockquote' | 'callout'; calloutKind?: string; inlines: InlineSpan[] }
  | { type: 'list-item'; ordered: boolean; index: number; depth: number; inlines: InlineSpan[] }
  | { type: 'figure'; src: string; alt: string; captionText?: string }
  | { type: 'code-block'; language: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'math-block'; tex: string }
  | { type: 'hr' };

export interface RawIngestResult {
  meta: {
    sourceType: SourceType;
    url?: string;
    title: string;
    author?: string;
    siteName?: string;
  };
  blocks: RawBlock[];
  footnotes: Record<string, FootnoteDef>;
  /** In-page link targets ("S4.F6") -> index into `blocks` */
  anchors?: Record<string, number>;
  /** Formula key (linear text, or "block:" + TeX) -> sanitized MathML */
  math?: Record<string, string>;
}

/** Post-assembly block stored in NovaDocument */
export type Block =
  | { id: number; type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'paragraph' | 'blockquote' | 'callout'; calloutKind?: string; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'list-item'; ordered: boolean; index: number; depth: number; inlines: InlineSpan[]; startToken: number; endToken: number }
  | { id: number; type: 'figure'; src: string; alt: string; captionText?: string; tokenIndex: number }
  | { id: number; type: 'code-block'; language: string; code: string; tokenIndex: number }
  | { id: number; type: 'table'; headers: string[]; rows: string[][]; tokenIndex: number }
  | { id: number; type: 'math-block'; tex: string; tokenIndex: number }
  | { id: number; type: 'hr'; startToken: number; endToken: number };

export interface HeadingNode {
  headingIndex: number;
  blockId: number;
  level: 1 | 2 | 3 | 4 | 5 | 6;
  title: string;
  startToken: number;
  endToken: number;           // exclusive: runs until next heading or tokens.length
}

export interface Token {
  index: number;
  blockId: number;
  sentenceId: number;
  headingIndex: number;       // -1 before first heading, else index into headings[]
  raw: string;
  display: string;
  strippedDisplay: string | null;
  orpOffset: number;          // UTF-16 offset in `display`
  orpLength: number;          // UTF-16 code-unit length of ORP grapheme
  strippedOrpOffset?: number;
  strippedOrpLength?: number;
  continuation: '-' | '/' | null;
  linkUrl: string | null;
  footnoteId: string | null;
  parenContext: string[];     // open delimiters BEFORE this token
  parenDepth: number;         // open depth DURING this token
  /** RSVP cues: every open delimiter BEFORE this token, quotes included, in nesting order.
   *  Absent on documents saved before v3 (fall back to `parenContext`). */
  cueContext?: string[];
  /** RSVP cues: closing brackets to echo after this word, innermost first. */
  cueClose?: string[];
  complexityFactor: number;   // 0.88 .. 1.35 (1.0 = neutral)
  flags: TokenFlagMask;
}

export interface PhraseChunk {
  chunkIndex: number;
  startToken: number;
  endToken: number;           // exclusive (1..3 tokens)
  text: string;
  orpOffset: number;
  orpLength: number;
}

export interface NovaDocument {
  id: string;
  meta: {
    sourceType: SourceType;
    url?: string;
    title: string;
    author?: string;
    siteName?: string;
    createdAt: number;
  };
  blocks: Block[];
  headings: HeadingNode[];
  footnotes: Record<string, FootnoteDef>;
  /** In-page link targets ("S4.F6") -> block id; absent on documents saved before v2.1 */
  anchors?: Record<string, number>;
  /** Formula key (linear text, or "block:" + TeX) -> sanitized MathML; absent before v2.5 */
  math?: Record<string, string>;
  tokens: Token[];
  sentenceStarts: number[];   // sentenceId -> first token index
  chunks2: PhraseChunk[];
  chunks3: PhraseChunk[];
}

export interface ReadingSession {
  docId: string;
  url?: string;
  title: string;
  tokenIndex: number;
  totalTokens: number;
  mode: ReaderMode;
  updatedAt: number;
  /** Sections marked unread (skipped), by their heading's first token */
  unread?: number[];
}

export interface ArticleHighlight {
  id: string;
  docId: string;
  startToken: number;
  endToken: number;           // inclusive
  text: string;
  headingTitle?: string;
  note?: string;
  createdAt: number;
}

/** Why the view (or cursor) jumped somewhere; names the way back ("Back to before search") */
export type JumpReason = 'link' | 'outline' | 'palette' | 'progress' | 'search' | 'highlight' | 'section' | 'phone';

/** Hover label of the Go back control, by what the jump was */
export const BACK_LABELS: Record<JumpReason, string> = {
  link: 'Back to before link jump',
  outline: 'Back to before outline jump',
  palette: 'Back to before palette jump',
  progress: 'Back to before progress jump',
  search: 'Back to before search',
  highlight: 'Back to before highlight jump',
  section: 'Back to before section jump',
  /** Opened from a "Continue on phone" link: back to where this device was reading */
  phone: "Back to this phone's place",
};

/** A place in the view: a token and how far below the view's top edge it sits */
export interface ViewAnchor {
  token: number;
  offsetPx: number;
}

/** One step of "Go back" */
export interface BackEntry {
  /** Where the view was */
  anchor: ViewAnchor;
  reason: JumpReason;
  /** Token of the link / control the jump started from (flashed on return) */
  fromToken?: number;
  /** Paced modes: the cursor position to return to */
  restoreIndex?: number;
}

/** Engine -> stage: show a place without moving the cursor (peek), or return from one */
export interface ViewRequest {
  seq: number;
  type: 'peek' | 'restore';
  token: number;
  endToken?: number;
  anchor?: ViewAnchor;
  flashToken?: number;
}

/** appendix covers all other back matter (acknowledgements, supplementary material) */
export type SectionKind = 'references' | 'appendix' | 'comments';

/** A back-matter section that can be collapsed and read on request */
export interface DocSection {
  id: string;
  kind: SectionKind;
  title: string;
  startToken: number;
  /** exclusive */
  endToken: number;
  words: number;
}

/** What playback and stepping skip over */
export interface ReadFilter {
  skipCitations: boolean;
  hidden: readonly DocSection[];
}

/** End-of-text chooser: the collapsed sections on offer and the selected one */
export interface SectionPrompt {
  sections: DocSection[];
  selected: number;
}

export interface FlashEvent {
  seq: number;
  kind: FlashKind;
  source: 'key' | 'pointer';
}

/** blink: the word fades out and back at a sentence end; rest: the rest card */
export interface NudgeEvent {
  seq: number;
  kind: 'blink' | 'rest';
  /** blink: how long progression waits in total; rest: how long Space must be held to skip */
  holdMs: number;
}

/** Reading done since this sitting began */
export interface SittingStats {
  words: number;
  activeMs: number;
}

/** Finished the text; tier scales with the words read this sitting (0 = too little to mark) */
export interface CompletionEvent {
  seq: number;
  words: number;
  tier: 0 | 1 | 2 | 3;
}

/** Shared Reactive Engine Interface consumed by all WP-3A & WP-3B UI components */
export interface IReaderEngine {
  readonly doc: ReadonlySignal<NovaDocument | null>;
  readonly settings: ReadonlySignal<NovaSettings>;
  readonly playing: ReadonlySignal<boolean>;
  readonly mode: ReadonlySignal<ReaderMode>;
  readonly currentIndex: ReadonlySignal<number>;
  /** Reader mode: passive scroll position (null = same as currentIndex) */
  readonly readingPosition: ReadonlySignal<number | null>;
  /** Index progress / ETA / section reflect (reading position in Reader mode) */
  readonly displayIndex: ReadonlySignal<number>;
  readonly effectiveWpm: ReadonlySignal<number>;
  readonly targetRampActive: ReadonlySignal<boolean>;
  readonly activeChunk: ReadonlySignal<PhraseChunk | null>;
  readonly activeBlock: ReadonlySignal<Block | null>;
  readonly activeMediaBlock: Signal<Block | null>;
  readonly activeHeadingIndex: ReadonlySignal<number>;
  readonly highlights: ReadonlySignal<ArticleHighlight[]>;
  readonly remainingMs: ReadonlySignal<number>;
  readonly totalMs: ReadonlySignal<number>;
  readonly progressRatio: ReadonlySignal<number>;
  /** End of the counted main text (exclusive); tokens.length unless back matter is excluded */
  readonly bodyEndToken: ReadonlySignal<number>;

  // ---- View-only jumps and Go back ----
  readonly backStack: ReadonlySignal<readonly BackEntry[]>;
  readonly viewRequest: ReadonlySignal<ViewRequest | null>;
  /** The text stage tells the engine where the view is (for BackEntry.anchor) */
  registerViewAnchorProvider(fn: (() => ViewAnchor | null) | null): void;
  /** Show a place without moving the cursor or the reading position */
  peek(token: number, reason: JumpReason, opts?: { endToken?: number; fromToken?: number }): void;
  /** Reader: peek. Paced modes: seek, remembering where the cursor was */
  navigate(token: number, reason: JumpReason): void;
  goBack(): BackEntry | null;
  /** Ends a run of search steps or a progress-bar drag (they share one Go back entry) */
  endJumpRun(): void;
  /**
   * Opened at a place handed over from another device ("Continue on phone"): Reader mode,
   * line focus and reading position on `token`, the view brought there with the landing
   * flash (on token..endToken). `backTo`: this device's own saved place, offered as Go back.
   */
  landAt(token: number, opts?: { endToken?: number; backTo?: number }): void;

  // ---- Collapsed sections ----
  readonly backSections: ReadonlySignal<readonly DocSection[]>;
  /** Collapsed right now: by setting, minus the ones expanded by hand */
  readonly hiddenSections: ReadonlySignal<readonly DocSection[]>;
  /** The collapsed section being read, if any */
  readonly activeSection: ReadonlySignal<DocSection | null>;
  readonly sectionPrompt: Signal<SectionPrompt | null>;
  // ---- Sections marked unread (skipped on purpose) ----
  /**
   * Marked sections, keyed by their heading's first token. A section runs from its heading
   * to the next heading of the same or a higher level, so it includes its subsections.
   */
  readonly unreadSections: ReadonlySignal<ReadonlySet<number>>;
  /** The marked token ranges [start, end), merged and sorted */
  readonly unreadRanges: ReadonlySignal<ReadonlyArray<readonly [number, number]>>;
  /** Marks (or unmarks) the section under this heading as unread */
  toggleUnread(headingToken: number): void;
  /** The heading token of the marked section containing `index` (innermost), if any */
  unreadSectionAt(index: number): number | null;

  /** The chooser is waiting for the finishing celebration to end */
  readonly sectionPromptPending: ReadonlySignal<boolean>;
  expandSection(id: string): void;
  collapseSection(id: string): void;
  playSection(id: string): void;
  dismissSectionPrompt(): void;

  // ---- Transient feedback, nudges, statistics ----
  readonly flash: ReadonlySignal<FlashEvent | null>;
  signalFlash(kind: FlashKind, source: 'key' | 'pointer'): void;
  readonly nudge: ReadonlySignal<NudgeEvent | null>;
  /**
   * Ends the rest card (nudge kind 'rest'): 'skipped' after the Space hold, 'completed'
   * when its countdown ran out. Playback resumes; until then play() does nothing.
   */
  finishRest(how: 'skipped' | 'completed'): void;
  /**
   * Fires one blink nudge now in the current style, to try it out. While playing it waits
   * for the next word boundary and holds progression as usual; when paused it plays at once.
   * Never moves the cursor or the reading position.
   */
  tryBlinkNudge(): void;
  readonly sitting: ReadonlySignal<SittingStats>;
  readonly completion: Signal<CompletionEvent | null>;
  /**
   * Reader mode: the line focus or reading position reached the end marker after the main
   * text. Marks finishing it (once per sitting) and, once per sitting, offers the
   * collapsed sections after the celebration.
   */
  reachedEnd(): void;
  /**
   * The finishing celebration is over (or was skipped / reduced to a still): the section
   * chooser waiting for it appears now. Safe to call when nothing is waiting.
   */
  completionShown(): void;

  loadDocument(doc: NovaDocument, initialIndex?: number): Promise<void>;
  play(opts?: { resumeHoldMs?: number }): void;
  pause(): void;
  togglePause(): void;
  setMode(mode: ReaderMode): void;
  seekToToken(index: number): void;
  /**
   * Reader mode: the token at the reading line. After a view-only jump (peek) the
   * position stays frozen until a call with `user: true` (the reader scrolled by wheel,
   * touch or key), Go back, a line move or Play.
   */
  setReadingPosition(index: number, opts?: { user?: boolean }): void;
  stepWord(delta: -1 | 1): void;
  stepParagraph(delta: -1 | 1): void;
  rewindSentence(): void;
  adjustSpeed(deltaWpm: number): void;
  toggleTargetRamp(): void;
  toggleSkipCitations(): void;
  toggleTts(): void;
  getRangeDurationMs(startToken: number, endToken: number): number;
  bookmarkCurrentSentence(): Promise<ArticleHighlight | null>;
  addHighlightRange(startToken: number, endToken: number, note?: string): Promise<ArticleHighlight | null>;
  removeHighlight(id: string): Promise<void>;
  exportHighlightsMarkdown(): string;
  dismissMediaCard(advance?: boolean): void;
  dispose(): void;
}

export interface StageProps {
  engine: IReaderEngine;
  rootNode: Document | ShadowRoot;
  /** The full-size text stage registers its StageHandle here (see ui/stage-handle.ts) */
  handleRef?: { current: import('../ui/stage-handle').StageHandle | null };
  /** Right-click on prose: open the reader's context menu */
  onContextMenuRequest?: (info: ProseContextMenuRequest) => void;
  /** Reader mode: your focus line is off screen (direction + how to get back), or null */
  onLineNavChange?: (nav: LineNav | null) => void;
}

export interface LineNav {
  /** Reader mode: where your focus line is, when it is off screen */
  dir: 'above' | 'below' | null;
  jump: () => void;
  /** Section / figure link jumps that can be undone */
  canGoBack: boolean;
  goBack: () => void;
  /** Guided / Split while playing: you scrolled away; resumes following the cursor (null when following) */
  resumeAutoScroll?: (() => void) | null;
}

export interface ProseContextMenuRequest {
  x: number;
  y: number;
  /** Token under the pointer (null when not over text) */
  tokenIndex: number | null;
  /** Active text selection, as an inclusive token range */
  selection: { startToken: number; endToken: number } | null;
}

/** Worker & Runtime RPC Discriminated Unions */
export type IngestWorkerRequest =
  | { id: string; type: 'INGEST_MARKDOWN'; text: string; title?: string; sourceType?: SourceType; url?: string }
  | { id: string; type: 'INGEST_PDF'; buffer: ArrayBuffer; fileName: string }
  | { id: string; type: 'ASSEMBLE_RAW'; raw: RawIngestResult };

export type IngestWorkerResponse =
  | { id: string; ok: true; doc: NovaDocument }
  | { id: string; ok: false; error: string };

export type DbRpcCall =
  | { method: 'getDocument'; args: [docId: string] }
  | { method: 'saveDocument'; args: [doc: NovaDocument] }
  | { method: 'getSession'; args: [docId: string] }
  | { method: 'getSessionByUrl'; args: [url: string] }
  | { method: 'saveSession'; args: [session: ReadingSession] }
  | { method: 'getRecentSessions'; args: [limit?: number] }
  | { method: 'getHighlights'; args: [docId: string] }
  | { method: 'saveHighlight'; args: [highlight: ArticleHighlight] }
  | { method: 'deleteHighlight'; args: [id: string] };

export type RuntimeMessage =
  /** locate: also report the token at the selection start / the right-clicked word (response.startToken) */
  | { type: 'NOVA_EXTRACT_PAGE'; onlySelection?: boolean; locate?: 'selection' | 'pointer' }
  /** mode / play: "Read from here" plays in the last paced mode; "Open page here" opens Reader */
  | { type: 'NOVA_OPEN_OVERLAY'; docId: string; startToken?: number; mode?: ReaderMode; play?: boolean }
  /** Content script -> background, on right mouse down: what the context menu can offer here */
  | { type: 'NOVA_MENU_CONTEXT'; hasSelection: boolean; hasWord: boolean }
  /** Reader -> background (the only writer of the statistics): words read since the last report */
  | { type: 'NOVA_STATS_ADD'; day: string; words: number; activeMs: number; finished?: boolean }
  | { type: 'NOVA_DB_RPC'; call: DbRpcCall }
  | { type: 'NOVA_LAUNCH_DOC'; docId: string; surface: ReaderSurface }
  /** Reader -> background: reveal this passage on the document's original page */
  | { type: 'NOVA_SHOW_ON_PAGE'; url: string; text: string }
  /** Background -> content script: reveal the passage if this tab is that page */
  | { type: 'NOVA_REVEAL_TEXT'; url: string; text: string };
