import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { createTtsController } from '../src/engine/tts-controller';
import { MAX_RECENT_SESSIONS } from '../src/shared/constants';
import { TokenFlag, type Block, type NovaDocument, type PhraseChunk, type Token } from '../src/shared/types';
import {
  getDocument,
  getHighlights,
  getRecentSessions,
  getSession,
  getSessionByUrl,
  handleDbRpc,
  resetDbConnectionForTest,
  saveDocument,
  saveHighlight,
  saveSession,
} from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { setForceRpcForTest, storageClient } from '../src/storage/storage-client';

function buildRichTestDoc(): NovaDocument {
  const words = [
    'Introduction', // 0: H1
    'Alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta.', // 1..6: sentence 1 (6 words)
    'Second', 'sentence', 'starts', 'here', 'and', 'ends', 'now.', // 7..13: sentence 2 (7 words)
    '[Figure]', // 14: InspectableMedia figure
    'Methods', // 15: H2
    'w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9',
    'w10', 'w11', 'w12', 'w13', 'w14', 'w15', 'w16', 'w17', 'w18', 'w19',
    'w20', 'w21', 'w22', 'w23', 'w24', 'w25.', // 16..41: sentence 3 (26 words > 25)
  ];

  const blocks: Block[] = [
    { id: 0, type: 'heading', level: 1, inlines: [], startToken: 0, endToken: 1 },
    { id: 1, type: 'paragraph', inlines: [], startToken: 1, endToken: 14 },
    { id: 2, type: 'figure', src: 'https://example.com/fig.png', alt: 'Chart', tokenIndex: 14 },
    { id: 3, type: 'heading', level: 2, inlines: [], startToken: 15, endToken: 16 },
    { id: 4, type: 'paragraph', inlines: [], startToken: 16, endToken: 42 },
  ];

  const headings = [
    { headingIndex: 0, blockId: 0, level: 1 as const, title: 'Introduction', startToken: 0, endToken: 15 },
    { headingIndex: 1, blockId: 3, level: 2 as const, title: 'Methods', startToken: 15, endToken: 42 },
  ];

  const tokens: Token[] = words.map((w, index) => {
    let blockId = 1;
    let sentenceId = 1;
    let headingIndex = 0;
    let flags: number = TokenFlag.None;

    if (index === 0) {
      blockId = 0;
      sentenceId = 0;
      flags = TokenFlag.HeadingWord | TokenFlag.BlockEnd;
    } else if (index >= 1 && index <= 6) {
      blockId = 1;
      sentenceId = 1;
      if (index === 6) flags = TokenFlag.SentenceEnd;
    } else if (index >= 7 && index <= 13) {
      blockId = 1;
      sentenceId = 2;
      if (index === 13) flags = TokenFlag.SentenceEnd | TokenFlag.BlockEnd;
    } else if (index === 14) {
      blockId = 2;
      sentenceId = 3;
      flags = TokenFlag.InspectableMedia | TokenFlag.BlockEnd;
    } else if (index === 15) {
      blockId = 3;
      sentenceId = 4;
      headingIndex = 1;
      flags = TokenFlag.HeadingWord | TokenFlag.BlockEnd;
    } else {
      blockId = 4;
      sentenceId = 5;
      headingIndex = 1;
      if (index === 41) flags = TokenFlag.SentenceEnd | TokenFlag.BlockEnd;
    }

    return {
      index,
      blockId,
      sentenceId,
      headingIndex,
      raw: w,
      display: w,
      strippedDisplay: null,
      orpOffset: 0,
      orpLength: 1,
      continuation: null,
      linkUrl: null,
      footnoteId: null,
      parenContext: [],
      parenDepth: 0,
      complexityFactor: 1.0,
      flags,
    };
  });

  const chunks2: PhraseChunk[] = [
    { chunkIndex: 0, startToken: 1, endToken: 3, text: 'Alpha beta', orpOffset: 3, orpLength: 1 },
    { chunkIndex: 1, startToken: 3, endToken: 5, text: 'gamma delta', orpOffset: 2, orpLength: 1 },
    { chunkIndex: 2, startToken: 5, endToken: 7, text: 'epsilon zeta.', orpOffset: 3, orpLength: 1 },
  ];

  return {
    id: 'doc-rich-1',
    meta: {
      sourceType: 'webpage',
      url: 'https://example.com/article?utm_source=test#top',
      title: 'Deep Reading Research',
      author: 'Ada Lovelace',
      createdAt: 1000,
    },
    blocks,
    headings,
    footnotes: {},
    tokens,
    sentenceStarts: [0, 1, 7, 14, 15, 16],
    chunks2,
    chunks3: [],
  };
}

describe('IndexedDB LRU store & RPC fallback', () => {
  beforeEach(async () => {
    setForceRpcForTest(false);
    await resetDbConnectionForTest();
  });

  afterEach(async () => {
    setForceRpcForTest(false);
    await resetDbConnectionForTest();
  });

  it('canonicalizes URLs for getSessionByUrl and evicts oldest entries past 30 documents while preserving highlights', async () => {
    // Save highlight on doc-1 (which will be evicted from documents/sessions)
    await saveHighlight({
      id: 'hl-keep-1',
      docId: 'doc-1',
      startToken: 0,
      endToken: 2,
      text: 'Preserved highlight',
      createdAt: 500,
    });

    const total = MAX_RECENT_SESSIONS + 5;
    for (let i = 1; i <= total; i++) {
      const id = `doc-${i}`;
      await saveDocument({
        id,
        meta: {
          sourceType: 'markdown',
          url: `https://example.com/post-${i}`,
          title: `Doc ${i}`,
          createdAt: i * 1000,
        },
        blocks: [],
        headings: [],
        footnotes: {},
        tokens: [],
        sentenceStarts: [],
        chunks2: [],
        chunks3: [],
      });
      await saveSession({
        docId: id,
        url: `https://example.com/post-${i}?utm_campaign=x#sec`,
        title: `Doc ${i}`,
        tokenIndex: i,
        totalTokens: 100,
        mode: 'rsvp',
        updatedAt: i * 1000,
      });
    }

    // Oldest 5 should be evicted
    for (let i = 1; i <= 5; i++) {
      expect(await getDocument(`doc-${i}`)).toBeUndefined();
      expect(await getSession(`doc-${i}`)).toBeUndefined();
    }

    // Highlight on evicted doc-1 is preserved
    const preserved = await getHighlights('doc-1');
    expect(preserved).toHaveLength(1);
    expect(preserved[0].text).toBe('Preserved highlight');

    // Newest 30 are retained and URL lookup canonicalizes utm/hash
    const recent = await getRecentSessions();
    expect(recent).toHaveLength(MAX_RECENT_SESSIONS);
    expect(recent[0].docId).toBe(`doc-${total}`);

    const byUrl = await getSessionByUrl('https://example.com/post-35?utm_medium=email#bottom');
    expect(byUrl?.docId).toBe('doc-35');
    expect(byUrl?.url).toBe('https://example.com/post-35');
  });

  it('routes through NOVA_DB_RPC when not on extension origin', async () => {
    const doc = buildRichTestDoc();
    const sendSpy = vi
      .spyOn(chrome.runtime, 'sendMessage')
      .mockImplementation(async (message: unknown) => {
        const msg = message as { type: string; call: Parameters<typeof handleDbRpc>[0] };
        expect(msg.type).toBe('NOVA_DB_RPC');
        return handleDbRpc(msg.call);
      });

    setForceRpcForTest(true);
    await storageClient.saveDocument(doc);
    const fetched = await storageClient.getDocument(doc.id);
    expect(fetched?.meta.title).toBe('Deep Reading Research');
    expect(sendSpy).toHaveBeenCalledTimes(2);

    sendSpy.mockRestore();
  });
});

describe('ReaderEngine navigation, media policy, ramp, auto-pause & highlights export', () => {
  beforeEach(async () => {
    setForceRpcForTest(false);
    await resetDbConnectionForTest();
    updateSettings({
      wpm: 300,
      chunkSize: 1,
      skipCitations: false,
      figurePolicy: 'pause-card',
      targetWpm: 0,
      autoPauseOnBlur: true,
      ttsEnabled: false,
      rampUpWords: 4,
      resumeQuickMs: 1000,
      resumeQuickFraction: 0.8,
      resumeMediumMs: 2000,
      resumeMediumFraction: 0.65,
      rampUpStartFraction: 0.5,
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  it('supports word/chunk stepping, paragraph stepping, and 3-branch rewindSentence', async () => {
    const engine = new ReaderEngine();
    const doc = buildRichTestDoc();
    await engine.loadDocument(doc, 0);

    // O(1) range durations match totalMs
    expect(engine.getRangeDurationMs(0, doc.tokens.length)).toBeCloseTo(engine.totalMs.value, 1);
    expect(engine.getRangeDurationMs(0, 15) + engine.getRangeDurationMs(15, 42)).toBeCloseTo(
      engine.totalMs.value,
      1,
    );

    // Chunk stepping with chunkSize: 2
    updateSettings({ chunkSize: 2 });
    engine.seekToToken(1);
    expect(engine.activeChunk.value?.text).toBe('Alpha beta');
    engine.stepWord(1);
    expect(engine.currentIndex.value).toBe(3);
    expect(engine.activeChunk.value?.text).toBe('gamma delta');
    engine.stepWord(-1);
    expect(engine.currentIndex.value).toBe(1);

    updateSettings({ chunkSize: 1 });
    // Paragraph forward / backward
    engine.seekToToken(3);
    engine.stepParagraph(1);
    expect(engine.currentIndex.value).toBe(14); // figure block
    engine.stepParagraph(1);
    expect(engine.currentIndex.value).toBe(15); // Methods heading
    engine.stepParagraph(-1);
    expect(engine.currentIndex.value).toBe(14);

    // rewindSentence branch 1: within first 3 words of sentence 2 (starts at 7) -> hops to sentence 1 start (1)
    engine.seekToToken(8);
    engine.rewindSentence();
    expect(engine.currentIndex.value).toBe(1);

    // rewindSentence branch 3: middle of normal sentence 2 (7..13, len 7 <= 25) -> hops to sentence 2 start (7)
    engine.seekToToken(11);
    engine.rewindSentence();
    expect(engine.currentIndex.value).toBe(7);

    // rewindSentence branch 2: long sentence (> 25 words, starts at 16) -> hops back 12 words
    engine.seekToToken(35);
    engine.rewindSentence();
    expect(engine.currentIndex.value).toBe(23);

    engine.dispose();
  });

  it('auto-pauses on pause-card media during RSVP playback and resumes via dismissMediaCard(true)', async () => {
    const engine = new ReaderEngine();
    const doc = buildRichTestDoc();
    await engine.loadDocument(doc, 13);

    vi.useFakeTimers();
    engine.play();
    expect(engine.playing.value).toBe(true);
    expect(engine.currentIndex.value).toBe(13);

    // Advance past token 13 delay -> hits token 14 (figure with pause-card)
    await vi.advanceTimersByTimeAsync(2000);
    expect(engine.playing.value).toBe(false);
    expect(engine.activeMediaBlock.value?.type).toBe('figure');
    expect(engine.currentIndex.value).toBe(15); // advanced past figure

    // Dismiss & resume
    engine.dismissMediaCard(true);
    expect(engine.activeMediaBlock.value).toBeNull();
    expect(engine.playing.value).toBe(true);
    expect(engine.currentIndex.value).toBe(15);

    engine.dispose();
  });

  it('runs target WPM S-curve ramp transiently without writing settings.wpm to sync storage', async () => {
    const { flushSettingsSync } = await import('../src/storage/settings-store');
    const setSpy = vi.spyOn(chrome.storage.sync, 'set');
    const engine = new ReaderEngine();
    const doc = buildRichTestDoc();
    updateSettings({ wpm: 300, targetWpm: 600, targetWpmRampMinutes: 0.5, rampUpWords: 0 });
    await flushSettingsSync();
    setSpy.mockClear();

    await engine.loadDocument(doc, 16);
    vi.useFakeTimers();
    engine.toggleTargetRamp();
    expect(engine.targetRampActive.value).toBe(true);

    engine.play();
    await vi.advanceTimersByTimeAsync(5000);
    engine.pause();

    expect(engine.effectiveWpm.value).toBeGreaterThan(300);
    expect(engine.settings.value.wpm).toBe(300);
    expect(setSpy).not.toHaveBeenCalled();

    setSpy.mockRestore();
    engine.dispose();
  });

  it('auto-pauses on window blur and document visibilitychange', async () => {
    const engine = new ReaderEngine();
    const doc = buildRichTestDoc();
    await engine.loadDocument(doc, 16);

    engine.play();
    expect(engine.playing.value).toBe(true);

    window.dispatchEvent(new Event('blur'));
    expect(engine.playing.value).toBe(false);

    engine.play();
    expect(engine.playing.value).toBe(true);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(engine.playing.value).toBe(false);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });

    engine.dispose();
  });

  it('bookmarks sentences, manages highlights, and exports Obsidian Markdown grouped by heading', async () => {
    const engine = new ReaderEngine();
    const doc = buildRichTestDoc();
    await engine.loadDocument(doc, 2);

    // Bookmark sentence 1 (tokens 1..6 under heading 'Introduction')
    const h1 = await engine.bookmarkCurrentSentence();
    expect(h1).not.toBeNull();
    expect(h1?.startToken).toBe(1);
    expect(h1?.endToken).toBe(6);
    expect(h1?.headingTitle).toBe('Introduction');

    // Add highlight in Methods section (tokens 16..18)
    const h2 = await engine.addHighlightRange(16, 18, 'Key point');
    expect(h2?.headingTitle).toBe('Methods');

    const md = engine.exportHighlightsMarkdown();
    expect(md).toContain('# Deep Reading Research');
    expect(md).toContain('**Source:** https://example.com/article?utm_source=test#top');
    expect(md).toContain('## Introduction');
    expect(md).toContain('> Alpha beta gamma delta epsilon zeta.');
    expect(md).toContain('## Methods');
    expect(md).toContain('> w0 w1 w2');
    expect(md).toContain('*Note:* Key point');

    if (h1) {
      await engine.removeHighlight(h1.id);
    }
    expect(engine.highlights.value).toHaveLength(1);

    engine.dispose();
  });
});

describe('TtsController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { speechSynthesis?: unknown }).speechSynthesis;
    delete (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
  });

  it('maps word onboundary events to tokenIndex, cancels fallback timer, and cleans up on stop()', () => {
    const spoken: Array<{ text: string; onboundary?: ((e: SpeechSynthesisEvent) => void) | null; onend?: (() => void) | null }> = [];
    const cancelSpy = vi.fn();

    class MockUtterance {
      text: string;
      rate = 1;
      voice: unknown = null;
      onboundary: ((e: SpeechSynthesisEvent) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    (globalThis as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance =
      MockUtterance;
    (globalThis as unknown as { speechSynthesis: unknown }).speechSynthesis = {
      speak: (u: MockUtterance) => {
        spoken.push(u);
      },
      cancel: cancelSpy,
      getVoices: () => [],
    };

    const advances: number[] = [];
    const onEnd = vi.fn();
    const tts = createTtsController({
      onTokenAdvance: (idx) => advances.push(idx),
      onEnd,
    });

    const doc = buildRichTestDoc();
    tts.start(doc, 1, 1.0, null);
    expect(tts.active).toBe(true);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].text).toBe('Alpha beta gamma delta epsilon zeta.');
    expect(advances).toEqual([1]);

    // Fire word boundary for 'gamma' (offset 11)
    spoken[0].onboundary?.({ name: 'word', charIndex: 11 } as SpeechSynthesisEvent);
    expect(advances).toEqual([1, 3]);

    // Fallback timer should have been cancelled when real boundary fired
    vi.advanceTimersByTime(1500);
    expect(advances).toEqual([1, 3]);

    // Finish first sentence -> speaks next sentence
    spoken[0].onend?.();
    expect(spoken).toHaveLength(2);
    expect(spoken[1].text).toBe('Second sentence starts here and ends now.');

    // No boundary events on sentence 2 -> fallback timer advances tokens smoothly
    vi.advanceTimersByTime(500);
    expect(advances.length).toBeGreaterThan(3);

    tts.stop();
    expect(tts.active).toBe(false);
    expect(cancelSpy).toHaveBeenCalled();
  });
});
