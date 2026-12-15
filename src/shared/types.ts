import type { ReadonlySignal, Signal } from '@preact/signals';
import type { NovaSettings } from './settings';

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
export type ThemeChoice = 'system' | 'light' | 'sepia' | 'dark' | 'oled';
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

  loadDocument(doc: NovaDocument, initialIndex?: number): Promise<void>;
  play(opts?: { resumeHoldMs?: number }): void;
  pause(): void;
  togglePause(): void;
  setMode(mode: ReaderMode): void;
  seekToToken(index: number): void;
  setReadingPosition(index: number): void;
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
  onShowPreview?: (
    info: { rect: DOMRect; title?: string; body: string; url?: string; imageSrc?: string } | null,
  ) => void;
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
  | { type: 'NOVA_EXTRACT_PAGE'; onlySelection?: boolean }
  | { type: 'NOVA_OPEN_OVERLAY'; docId: string }
  | { type: 'NOVA_DB_RPC'; call: DbRpcCall }
  | { type: 'NOVA_LAUNCH_DOC'; docId: string; surface: ReaderSurface }
  /** Reader -> background: reveal this passage on the document's original page */
  | { type: 'NOVA_SHOW_ON_PAGE'; url: string; text: string }
  /** Background -> content script: reveal the passage if this tab is that page */
  | { type: 'NOVA_REVEAL_TEXT'; url: string; text: string };
