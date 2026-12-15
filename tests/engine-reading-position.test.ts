import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findBackMatterStart, ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';

describe('Reader mode: focus line vs passive reading position', () => {
  let engine: ReaderEngine;

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, defaultMode: 'prose' });
    engine = new ReaderEngine();
    const md = `# Intro\n\n${'Some words in a sentence here. '.repeat(20)}\n\n## Second\n\n${'More words follow in this part. '.repeat(20)}`;
    await engine.loadDocument(assembleDocument(ingestMarkdown(md, { title: 'T' })), 0);
    engine.setMode('prose');
  });

  afterEach(async () => {
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  it('scrolling moves progress and section, not the focus line', () => {
    const second = engine.doc.value!.headings[1];
    engine.seekToToken(5);
    const lineProgress = engine.progressRatio.value;
    engine.setReadingPosition(second.startToken + 3);
    expect(engine.currentIndex.value).toBe(5);
    expect(engine.displayIndex.value).toBe(second.startToken + 3);
    expect(engine.progressRatio.value).toBeGreaterThan(lineProgress);
    expect(engine.activeHeadingIndex.value).toBe(1);
  });

  it('moving the focus line makes it the position again', () => {
    engine.setReadingPosition(60);
    engine.seekToToken(10);
    expect(engine.readingPosition.value).toBeNull();
    expect(engine.displayIndex.value).toBe(10);
  });

  it('outside Reader mode the focus line drives progress', () => {
    engine.seekToToken(10);
    engine.setReadingPosition(60);
    engine.setMode('guided');
    expect(engine.displayIndex.value).toBe(10);
  });

  it('resume-in-place holds the current word only briefly before advancing', async () => {
    engine.setMode('rsvp');
    engine.seekToToken(10);
    engine.play({ resumeHoldMs: 40 });
    await new Promise((r) => setTimeout(r, 120));
    const advancedWithHold = engine.currentIndex.value > 10;
    engine.pause();

    engine.seekToToken(10);
    engine.play(); // normal resume: full (ramped) word duration first
    await new Promise((r) => setTimeout(r, 120));
    const advancedNormally = engine.currentIndex.value > 10;
    engine.pause();

    expect(advancedWithHold).toBe(true);
    expect(advancedNormally).toBe(false);
  });

  it('play from Reader starts at the most recent position', () => {
    engine.seekToToken(10);
    engine.setReadingPosition(60);
    engine.play();
    expect(engine.mode.value).toBe('guided');
    expect(engine.currentIndex.value).toBeGreaterThanOrEqual(60);
    engine.pause();
  });
});

describe('progress over the main text only', () => {
  let engine: ReaderEngine;
  const md = [
    '# Paper',
    'Body words here for the main text. '.repeat(40),
    '## 7 Acknowledgements',
    'Thanks to many people. '.repeat(5),
    '## References',
    'Author A. Some title. 2020. '.repeat(20),
    '## Appendix A Training details',
    'Appendix words go here as well. '.repeat(40),
  ].join('\n\n');

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS });
    engine = new ReaderEngine();
    await engine.loadDocument(assembleDocument(ingestMarkdown(md, { title: 'T' })), 0);
  });

  afterEach(async () => {
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  it('ends the counted text at the first back-matter heading', () => {
    const d = engine.doc.value!;
    const ack = d.headings.find((h) => h.title.includes('Acknowledgements'))!;
    expect(findBackMatterStart(d)).toBe(ack.startToken);
    expect(engine.bodyEndToken.value).toBe(ack.startToken);
    engine.seekToToken(ack.startToken - 1);
    expect(engine.progressRatio.value).toBeGreaterThan(0.97);
    engine.seekToToken(d.tokens.length - 1);
    expect(engine.progressRatio.value).toBe(1);
    expect(engine.remainingMs.value).toBe(0);
  });

  it('counts everything when the setting is off', async () => {
    updateSettings({ progressMainBodyOnly: false });
    await new Promise((r) => setTimeout(r, 0));
    expect(engine.bodyEndToken.value).toBe(engine.doc.value!.tokens.length);
  });
});
