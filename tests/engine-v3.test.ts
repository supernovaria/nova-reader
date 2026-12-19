import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findBackMatterStart, ReaderEngine } from '../src/engine/reader-engine';
import { completionTier, FINISH_FAIR_SHARE, isFairShareRead, ReadTracker, SCROLL_WPM_CAP } from '../src/engine/read-tracker';
import { classifyHeading, findBackSections } from '../src/engine/sections';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { BACK_LABELS, type NovaDocument, type ReaderMode } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { applyStatsDelta, dayKey, emptyStats, summarizeStats } from '../src/storage/stats-store';

const para = (word: string, n = 12) => `${`${word} words make a sentence here. `.repeat(n)}`;

const PAPER_MD = [
  '# A paper',
  para('Intro'),
  '## Method',
  para('Method'),
  '## Results',
  para('Results'),
  '## Conclusion',
  para('Closing', 6),
  '## Acknowledgements',
  'We thank the reviewers for their help with this work.',
  '## References',
  '1. Smith, J. A study of things. 2020.',
  '2. Jones, K. Another study. 2021.',
  '## Appendix A Proofs',
  para('Proof', 4),
  '### A.1 Lemma',
  para('Lemma', 3),
  '## B Setup details',
  para('Setup', 4),
  '## 12 Comments',
  'Great post, thanks for writing it up so clearly.',
].join('\n\n');

function makeDoc(md = PAPER_MD): NovaDocument {
  return assembleDocument(ingestMarkdown(md, { title: 'T' }));
}

/** Runs the playback clock by hand until playback stops */
function runToStop(engine: ReaderEngine, seen: number[] = []): number[] {
  const tick = (engine as unknown as { onSchedulerTick(): number | null }).onSchedulerTick.bind(engine);
  for (let n = 0; n < 20000 && engine.playing.value; n++) {
    seen.push(engine.currentIndex.value);
    if (tick() === null) break;
  }
  seen.push(engine.currentIndex.value);
  return seen;
}

const quiet = {
  ...DEFAULT_SETTINGS,
  blinkNudge: false,
  restNudge: false,
  backStepOnResume: false,
  rampUpWords: 0,
  ttsEnabled: false,
  // No finishing effect, so the chooser appears at once (sequencing has its own tests)
  completionEffect: 'off' as const,
};

describe('back-matter sections', () => {
  it('classifies headings, keeping "Discussion" as main text', () => {
    expect(classifyHeading('References')).toBe('references');
    expect(classifyHeading('7 Bibliography')).toBe('references');
    expect(classifyHeading('Acknowledgments')).toBe('appendix');
    expect(classifyHeading('Appendix A Proofs')).toBe('appendix');
    expect(classifyHeading('Supplementary Material')).toBe('appendix');
    expect(classifyHeading('12 Comments')).toBe('comments');
    expect(classifyHeading('Leave a Reply')).toBe('comments');
    expect(classifyHeading('Discussion')).toBeNull();
    expect(classifyHeading('Results')).toBeNull();
  });

  it('finds each section up to the next heading of the same level; lettered headings after back matter are appendices', () => {
    const doc = makeDoc();
    const secs = findBackSections(doc);
    expect(secs.map((s) => [s.kind, s.title])).toEqual([
      ['appendix', 'Acknowledgements'],
      ['references', 'References'],
      ['appendix', 'Appendices (A–B)'],
      ['comments', '12 Comments'],
    ]);
    const appA = secs[2];
    const lemma = doc.headings.find((h) => h.title === 'A.1 Lemma')!;
    expect(lemma.startToken).toBeGreaterThan(appA.startToken);
    expect(lemma.startToken).toBeLessThan(appA.endToken);
    expect(secs.every((s) => s.words > 0 && s.endToken > s.startToken)).toBe(true);
  });

  it('finds back matter early in the text when main sections precede it (long appendices)', () => {
    // arXiv 2407.04622: acknowledgements and references at ~15% of the text, then pages of prompt listings
    const md = [
      '# Paper',
      '## 1 Introduction', para('Intro', 6),
      '## 2 Related Work', para('Related', 6),
      '## 3 Methods', para('Methods', 6),
      '## 5 Conclusion', para('Closing', 4),
      '## 6 Acknowledgements', 'We thank the reviewers.',
      '## References', '1. Smith, J. A study. 2020.',
      '## Appendix A Results by task type', para('Table', 6),
      '## Appendix H Prompt Templates', para('Prompt', 200),
    ].join('\n\n');
    const doc = makeDoc(md);
    const secs = findBackSections(doc);
    expect(secs.map((s) => s.title)).toEqual(['6 Acknowledgements', 'References', 'Appendices (A–H)']);
    expect(secs[0].startToken / doc.tokens.length).toBeLessThan(0.33);
    expect(findBackMatterStart(doc)).toBe(secs[0].startToken);
  });

  it('ignores back-matter headings early in the text (tables of contents)', () => {
    const doc = makeDoc(['# T', '## References', 'See below.', '## Body', para('Body', 40)].join('\n\n'));
    expect(findBackSections(doc)).toEqual([]);
  });

  it('gives a heading-less comment section a "Comments" heading at ingestion', () => {
    const html = `<html><body><article><h1>Post</h1><p>${para('Article', 20)}</p></article>
      <div id="comments"><div class="comment"><p>First! Lovely article, thanks a lot for this.</p></div>
      <div class="comment"><p>I disagree with the second point, but well argued overall.</p></div></div></body></html>`;
    const raw = ingestHtml(html, { url: 'https://example.com/post', sourceType: 'selection' });
    const headings = raw.blocks.filter((b) => b.type === 'heading').map((b) => (b.type === 'heading' ? b.inlines.map((i) => i.text).join('') : ''));
    expect(headings).toContain('Comments');
  });
});

describe('engine v3', () => {
  let engine: ReaderEngine;

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...quiet });
    engine = new ReaderEngine();
  });

  afterEach(async () => {
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
  });

  const collapseCombos = [0, 1, 2, 3, 4, 5, 6, 7].map((m) => ({
    collapseReferences: !!(m & 1),
    collapseAppendix: !!(m & 2),
    collapseComments: !!(m & 4),
  }));

  for (const chunkSize of [1, 2, 3] as const) {
    it(`playback never lands in a collapsed section (chunk size ${chunkSize}, all collapse combinations)`, async () => {
      for (const combo of collapseCombos) {
        updateSettings({ ...quiet, ...combo, chunkSize });
        await engine.loadDocument(makeDoc(), 0);
        engine.setMode('rsvp');
        const hidden = engine.hiddenSections.value;
        engine.play();
        const seen = runToStop(engine);
        for (const idx of seen) {
          for (const sec of hidden) {
            expect(idx >= sec.startToken && idx < sec.endToken, `${idx} in ${sec.title}`).toBe(false);
          }
        }
        expect(engine.progressRatio.value).toBeLessThanOrEqual(1);
        expect(engine.playing.value).toBe(false);
        if (hidden.length > 0) {
          expect(engine.sectionPrompt.value?.sections.map((s) => s.id)).toEqual(hidden.map((s) => s.id));
        } else {
          expect(engine.sectionPrompt.value).toBeNull();
        }
      }
    });
  }

  it('stepping by word and paragraph skips collapsed sections', async () => {
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('guided');
    const hidden = engine.hiddenSections.value;
    expect(hidden.length).toBe(4);
    for (let i = 0; i < 400; i++) {
      engine.stepWord(1);
      const idx = engine.currentIndex.value;
      expect(hidden.some((s) => idx >= s.startToken && idx < s.endToken)).toBe(false);
    }
    engine.seekToToken(0);
    for (let i = 0; i < 40; i++) {
      engine.stepParagraph(1);
      const idx = engine.currentIndex.value;
      expect(hidden.some((s) => idx >= s.startToken && idx < s.endToken)).toBe(false);
    }
  });

  it('restores a session saved inside References by opening that section', async () => {
    const doc = makeDoc();
    const refs = findBackSections(doc).find((s) => s.kind === 'references')!;
    await engine.loadDocument(doc, refs.startToken + 2);
    expect(engine.currentIndex.value).toBe(refs.startToken + 2);
    expect(engine.hiddenSections.value.some((s) => s.id === refs.id)).toBe(false);
  });

  it('seeking into a collapsed section opens it', async () => {
    await engine.loadDocument(makeDoc(), 0);
    const appA = engine.backSections.value.find((s) => s.title.startsWith('Appendices'))!;
    engine.seekToToken(appA.startToken + 3);
    expect(engine.currentIndex.value).toBe(appA.startToken + 3);
    expect(engine.hiddenSections.value.some((s) => s.id === appA.id)).toBe(false);
  });

  it('section playback: reads the picked section, offers the rest, then returns to Reader', async () => {
    updateSettings({ ...quiet, collapseComments: false, collapseAppendix: false });
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('rsvp');
    const refs = engine.backSections.value.find((s) => s.kind === 'references')!;
    engine.play();
    runToStop(engine);
    expect(engine.sectionPrompt.value?.sections.map((s) => s.id)).toEqual([refs.id]);

    engine.playSection(refs.id);
    expect(engine.activeSection.value?.id).toBe(refs.id);
    expect(engine.mode.value).toBe('rsvp');
    const seen = runToStop(engine);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(refs.startToken);
    expect(Math.max(...seen)).toBeLessThan(refs.endToken);
    expect(engine.activeSection.value).toBeNull();
    expect(engine.sectionPrompt.value).toBeNull();
    expect(engine.mode.value).toBe('prose');
  });

  it('section playback returns to the chooser while sections remain', async () => {
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('guided');
    engine.play();
    runToStop(engine);
    const first = engine.sectionPrompt.value!;
    expect(first.sections.length).toBe(4);
    const refs = first.sections.find((s) => s.kind === 'references')!;
    engine.playSection(refs.id);
    runToStop(engine);
    const again = engine.sectionPrompt.value!;
    expect(again.sections.length).toBe(3);
    expect(again.sections[again.selected].startToken).toBeGreaterThanOrEqual(refs.endToken);
    engine.dismissSectionPrompt();
    expect(engine.sectionPrompt.value).toBeNull();
    expect(engine.mode.value).toBe('prose');
  });

  /** Pretends this sitting read `words` words, so the finish lands in a tier with an effect */
  const pretendRead = (words: number) =>
    Object.defineProperty((engine as unknown as { tracker: object }).tracker, 'words', { get: () => words, configurable: true });

  for (const mode of ['rsvp', 'guided', 'split'] as ReaderMode[]) {
    it(`end of the main text (${mode}): the celebration plays first, then the chooser`, async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      updateSettings({ ...quiet, completionEffect: 'burn' });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode(mode);
      pretendRead(1200);
      engine.play();
      runToStop(engine);
      expect(engine.completion.value?.tier).toBe(2);
      // Not both at once: the chooser waits for the celebration
      expect(engine.sectionPrompt.value).toBeNull();
      expect(engine.sectionPromptPending.value).toBe(true);
      engine.completionShown();
      expect(engine.sectionPromptPending.value).toBe(false);
      expect(engine.sectionPrompt.value?.sections.length).toBe(4);
      // Reading a collapsed section to its end offers the rest at once, without a second finish
      const seq = engine.completion.value!.seq;
      engine.playSection(engine.sectionPrompt.value!.sections[0].id);
      runToStop(engine);
      expect(engine.completion.value?.seq).toBe(seq);
      expect(engine.sectionPromptPending.value).toBe(false);
      expect(engine.sectionPrompt.value?.sections.length).toBe(3);
      vi.useRealTimers();
    });
  }

  it('the chooser still appears if nothing reports the celebration ended; Play skips the wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ ...quiet, completionEffect: 'confetti' });
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('rsvp');
    pretendRead(4000);
    engine.play();
    runToStop(engine);
    expect(engine.sectionPrompt.value).toBeNull();
    vi.advanceTimersByTime(3300);
    expect(engine.sectionPrompt.value).not.toBeNull();

    // Again, with Play pressed during the celebration
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('rsvp');
    pretendRead(4000);
    engine.play();
    runToStop(engine);
    expect(engine.sectionPromptPending.value).toBe(true);
    const at = engine.currentIndex.value;
    engine.play();
    expect(engine.playing.value).toBe(false);
    expect(engine.currentIndex.value).toBe(at);
    expect(engine.sectionPrompt.value).not.toBeNull();
    vi.useRealTimers();
  });

  it('a short read with no effect shows the chooser at once', async () => {
    updateSettings({ ...quiet, completionEffect: 'burn' });
    const doc = makeDoc();
    await engine.loadDocument(doc, 0);
    // Resume 60 tokens before the end of the main text: 40 words is a fair share of that
    await engine.loadDocument(doc, engine.bodyEndToken.value - 60);
    engine.setMode('guided');
    pretendRead(40);
    engine.play();
    runToStop(engine);
    expect(engine.completion.value?.tier).toBe(0);
    expect(engine.sectionPrompt.value).not.toBeNull();
  });

  it("Reader's end marker finishes once and offers the collapsed sections once per sitting", async () => {
    updateSettings({ ...quiet, completionEffect: 'burn' });
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('prose');
    pretendRead(900);
    engine.reachedEnd();
    expect(engine.completion.value?.tier).toBe(2);
    const seq = engine.completion.value!.seq;
    expect(engine.sectionPromptPending.value).toBe(true);
    engine.completionShown();
    expect(engine.sectionPrompt.value?.sections.length).toBe(4);
    engine.dismissSectionPrompt();
    expect(engine.mode.value).toBe('prose');
    // Coming back to the marker: no second finish, no second chooser
    engine.reachedEnd();
    engine.completionShown();
    expect(engine.completion.value?.seq).toBe(seq);
    expect(engine.sectionPrompt.value).toBeNull();
  });

  describe('sections marked unread', () => {
    // Its own document id, so saved marks never reach other tests' sessions
    const unreadDoc = () => assembleDocument(ingestMarkdown(PAPER_MD, { title: 'Unread marks' }));
    const heading = (doc: NovaDocument, title: string) => doc.headings.find((h) => h.title.startsWith(title))!;

    it('a section runs to the next heading of its level, subsections included, and unmarks', async () => {
      await engine.loadDocument(unreadDoc(), 0);
      const d = engine.doc.value!;
      const app = heading(d, 'Appendix A');
      const lemma = heading(d, 'A.1');
      const setup = heading(d, 'B Setup');
      engine.toggleUnread(app.startToken);
      expect(engine.unreadRanges.value).toEqual([[app.startToken, setup.startToken]]);
      expect(engine.unreadSectionAt(lemma.startToken + 2)).toBe(app.startToken);
      // a marked subsection inside merges into its parent's span
      engine.toggleUnread(lemma.startToken);
      expect(engine.unreadRanges.value).toEqual([[app.startToken, setup.startToken]]);
      expect(engine.unreadSectionAt(lemma.startToken + 2)).toBe(lemma.startToken);
      engine.toggleUnread(lemma.startToken);
      engine.toggleUnread(app.startToken);
      expect(engine.unreadRanges.value).toEqual([]);
      // not a heading: ignored
      engine.toggleUnread(app.startToken + 1);
      expect(engine.unreadSections.value.size).toBe(0);
    });

    it('words in unread sections are not counted, and are taken back when marked later', async () => {
      await engine.loadDocument(unreadDoc(), 0);
      const d = engine.doc.value!;
      const method = heading(d, 'Method');
      const results = heading(d, 'Results');
      const methodWords = results.startToken - method.startToken;
      engine.setMode('guided');
      engine.seekToToken(0);
      engine.play();
      const tick = (engine as unknown as { onSchedulerTick(): number | null }).onSchedulerTick.bind(engine);
      while (engine.currentIndex.value < results.startToken + 5) tick();
      engine.pause();
      const before = engine.sitting.value.words;
      expect(before).toBeGreaterThan(methodWords);
      engine.toggleUnread(method.startToken);
      expect(engine.sitting.value.words).toBe(before - methodWords);
      // Reading through it again counts nothing in it
      engine.seekToToken(method.startToken);
      engine.play();
      while (engine.currentIndex.value < results.startToken) tick();
      engine.pause();
      expect(engine.sitting.value.words).toBe(before - methodWords);
      // Unmarked: reading it counts again
      engine.toggleUnread(method.startToken);
      engine.seekToToken(method.startToken);
      engine.play();
      while (engine.currentIndex.value < results.startToken) tick();
      engine.pause();
      expect(engine.sitting.value.words).toBeGreaterThanOrEqual(before - 1);
    });

    it('unread sections ahead leave the time left; finishing scales to the words actually read', async () => {
      updateSettings({ ...quiet, completionEffect: 'off' });
      await engine.loadDocument(unreadDoc(), 0);
      const d = engine.doc.value!;
      const results = heading(d, 'Results');
      const left = engine.remainingMs.value;
      engine.toggleUnread(results.startToken);
      const skipped = engine.getRangeDurationMs(results.startToken, heading(d, 'Conclusion').startToken);
      expect(engine.remainingMs.value).toBeCloseTo(left - skipped, 0);
      engine.setMode('rsvp');
      engine.play();
      runToStop(engine);
      const read = engine.completion.value!.words;
      engine.toggleUnread(results.startToken);
      expect(read).toBe(engine.sitting.value.words);
      expect(read).toBeLessThan(engine.bodyEndToken.value - (heading(d, 'Conclusion').startToken - results.startToken) + 1);
    });
  });

  for (const mode of ['rsvp', 'guided', 'split', 'prose'] as ReaderMode[]) {
    it(`peek and Go back leave the cursor and reading position alone (${mode})`, async () => {
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode(mode);
      engine.seekToToken(20);
      if (mode === 'prose') engine.setReadingPosition(30);
      const before = { idx: engine.currentIndex.value, rp: engine.readingPosition.value };
      engine.registerViewAnchorProvider(() => ({ token: 25, offsetPx: 12 }));

      engine.peek(200, 'search', { fromToken: 21 });
      expect(engine.viewRequest.value).toMatchObject({ type: 'peek', token: 200 });
      expect(engine.backStack.value.at(-1)).toMatchObject({ reason: 'search', anchor: { token: 25, offsetPx: 12 } });
      // Programmatic scrolling to the target does not move the reading position
      engine.setReadingPosition(200);
      expect(engine.currentIndex.value).toBe(before.idx);
      expect(engine.readingPosition.value).toBe(before.rp);

      const back = engine.goBack();
      expect(back?.reason).toBe('search');
      expect(BACK_LABELS[back!.reason]).toBe('Back to before search');
      expect(engine.viewRequest.value).toMatchObject({ type: 'restore', token: 25, flashToken: 21 });
      expect(engine.currentIndex.value).toBe(before.idx);
      expect(engine.readingPosition.value).toBe(before.rp);
      expect(engine.backStack.value.length).toBe(0);
    });
  }

  it('reading position stays frozen after a peek until the reader scrolls', async () => {
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('prose');
    engine.setReadingPosition(30);
    engine.peek(300, 'link');
    engine.setReadingPosition(300);
    expect(engine.readingPosition.value).toBe(30);
    engine.setReadingPosition(310, { user: true });
    expect(engine.readingPosition.value).toBe(310);
  });

  it('navigate in a paced mode seeks and Go back restores the cursor', async () => {
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('guided');
    engine.seekToToken(40);
    engine.navigate(250, 'outline');
    expect(engine.currentIndex.value).toBe(250);
    engine.goBack();
    expect(engine.currentIndex.value).toBe(40);
  });

  it('navigate in Reader only peeks', async () => {
    await engine.loadDocument(makeDoc(), 0);
    engine.setMode('prose');
    engine.seekToToken(40);
    engine.navigate(250, 'progress');
    expect(engine.currentIndex.value).toBe(40);
    expect(engine.viewRequest.value?.type).toBe('peek');
  });

  describe('back-step on resume', () => {
    async function pauseFor(ms: number) {
      updateSettings({ ...quiet, backStepOnResume: true, resumeEaseStrength: 'normal' });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('rsvp');
      engine.seekToToken(10);
      engine.play();
      engine.pause();
      (engine as unknown as { pausedAtTime: number }).pausedAtTime = Date.now() - ms;
      engine.play();
      const idx = engine.currentIndex.value;
      engine.pause();
      return idx;
    }

    it('starts at the 3.6 speeds after a pause at the default ease (80 % / 65 % / ramp start)', async () => {
      updateSettings({ ...quiet, rampUpWords: 5, resumeEaseStrength: DEFAULT_SETTINGS.resumeEaseStrength });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('rsvp');
      engine.seekToToken(10);
      const fractionAfter = (ms: number) => {
        engine.play();
        engine.pause();
        (engine as unknown as { pausedAtTime: number }).pausedAtTime = Date.now() - ms;
        engine.play();
        const f = (engine as unknown as { currentRampFraction: number }).currentRampFraction;
        engine.pause();
        return f;
      };
      expect(fractionAfter(1000)).toBe(0.8);
      expect(fractionAfter(1001)).toBe(0.65);
      expect(fractionAfter(2000)).toBe(0.65);
      expect(fractionAfter(2001)).toBe(0.5);
    });

    it('steps back after a long enough pause', async () => {
      expect(await pauseFor(5000)).toBe(8);
    });

    it('does not step back after a short pause', async () => {
      expect(await pauseFor(1000)).toBe(10);
      expect(await pauseFor(2900)).toBe(10);
      expect(await pauseFor(3000)).toBe(8);
    });

    it('does not step back when the cursor was moved while paused', async () => {
      updateSettings({ ...quiet, backStepOnResume: true, resumeEaseStrength: 'normal' });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('rsvp');
      engine.seekToToken(10);
      engine.play();
      engine.pause();
      engine.seekToToken(15);
      (engine as unknown as { pausedAtTime: number }).pausedAtTime = Date.now() - 10000;
      engine.play();
      expect(engine.currentIndex.value).toBe(15);
      engine.pause();
    });

    it('never steps back past the start of the block', async () => {
      updateSettings({ ...quiet, backStepOnResume: true, resumeEaseStrength: 'strong' });
      const doc = makeDoc();
      await engine.loadDocument(doc, 0);
      engine.setMode('rsvp');
      const method = doc.headings.find((h) => h.title === 'Method')!;
      const firstWord = method.endToken > method.startToken ? method.startToken + 2 : method.startToken;
      engine.seekToToken(firstWord + 1);
      engine.play();
      engine.pause();
      (engine as unknown as { pausedAtTime: number }).pausedAtTime = Date.now() - 10000;
      engine.play();
      const block = doc.tokens[engine.currentIndex.value].blockId;
      expect(block).toBe(doc.tokens[firstWord + 1].blockId);
      engine.pause();
    });
  });

  describe('nudges', () => {
    it('holds a sentence-end word for a blink once the interval has passed', async () => {
      // Default blink length: the same 250 + 400 + 250 ms hold as 3.6
      updateSettings({ ...quiet, blinkNudge: true, blinkNudgeIntervalSec: 10 });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('rsvp');
      engine.play();
      (engine as unknown as { blinkClockStart: number }).blinkClockStart = Date.now() - 11_000;
      const tick = (engine as unknown as { onSchedulerTick(): number | null }).onSchedulerTick.bind(engine);
      let blinkHold: number | null = null;
      let held = -1;
      for (let n = 0; n < 200 && blinkHold === null; n++) {
        const idx = engine.currentIndex.value;
        const d = tick();
        if (engine.nudge.value?.kind === 'blink') {
          blinkHold = d;
          held = idx;
          expect(engine.currentIndex.value).toBe(idx); // same word stays on screen
        }
      }
      expect(blinkHold).toBe(900);
      expect(engine.nudge.value).toMatchObject({ kind: 'blink', holdMs: 900 });
      expect(held).toBeGreaterThanOrEqual(0);
      engine.pause();
    });

    it('rest card at a paragraph end stops playback until finishRest', async () => {
      updateSettings({ ...quiet, restNudge: true, restNudgeIntervalMin: 5 });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('rsvp');
      engine.play();
      (engine as unknown as { restActiveMs: number }).restActiveMs = 6 * 60_000;
      runToStop(engine);
      expect(engine.nudge.value?.kind).toBe('rest');
      const idx = engine.currentIndex.value;
      engine.play();
      expect(engine.playing.value).toBe(false); // Space alone does not skip it
      engine.finishRest('skipped');
      expect(engine.nudge.value).toBeNull();
      expect(engine.playing.value).toBe(true);
      expect(engine.currentIndex.value).toBeGreaterThanOrEqual(idx);
      engine.pause();
    });
  });

  describe('a finish needs a fair share of the text', () => {
    const statsMsgs = (send: { mock: { calls: unknown[][] } }) =>
      send.mock.calls
        .map((c) => c[0] as { type: string; words: number; finished?: boolean })
        .filter((m) => m.type === 'NOVA_STATS_ADD');

    it(`jumping to the end in Reader (G) after a few words is not a finish, but still offers the hidden sections`, async () => {
      const send = vi.spyOn(chrome.runtime, 'sendMessage');
      updateSettings({ ...quiet, completionEffect: 'burn' });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('prose');
      pretendRead(15);
      engine.reachedEnd();
      expect(engine.completion.value).toBeNull();
      expect(engine.sectionPromptPending.value).toBe(false);
      expect(engine.sectionPrompt.value?.sections.length).toBe(4);
      expect(statsMsgs(send).some((m) => m.finished)).toBe(false);
      send.mockRestore();
    });

    it(`a resumed read from 60% that reads the rest is a finish`, async () => {
      const send = vi.spyOn(chrome.runtime, 'sendMessage');
      updateSettings({ ...quiet, collapseReferences: false, collapseAppendix: false, collapseComments: false });
      const doc = makeDoc();
      await engine.loadDocument(doc, 0);
      const at = Math.round(engine.bodyEndToken.value * 0.6);
      await engine.loadDocument(doc, at);
      engine.setMode('rsvp');
      engine.play();
      runToStop(engine);
      expect(engine.completion.value).not.toBeNull();
      expect(engine.completion.value!.words).toBeLessThan(doc.tokens.length * 0.6);
      expect(statsMsgs(send).filter((m) => m.finished).length).toBe(1);
      send.mockRestore();
    });

    it('a full read from the start is a finish', async () => {
      updateSettings({ ...quiet });
      await engine.loadDocument(makeDoc(), 0);
      engine.setMode('guided');
      engine.play();
      runToStop(engine);
      expect(engine.completion.value?.words).toBeGreaterThan(200);
    });

    it('the threshold is one constant', () => {
      expect(FINISH_FAIR_SHARE).toBe(0.5);
      expect(isFairShareRead(50, 100)).toBe(true);
      expect(isFairShareRead(49, 100)).toBe(false);
      expect(isFairShareRead(5, 0)).toBe(false);
    });
  });

  describe('reading statistics', () => {
    it('counts each word once per sitting and reports it', async () => {
      const send = vi.spyOn(chrome.runtime, 'sendMessage');
      updateSettings({ ...quiet, collapseReferences: false, collapseAppendix: false, collapseComments: false });
      const doc = makeDoc();
      await engine.loadDocument(doc, 0);
      engine.setMode('rsvp');
      engine.play();
      runToStop(engine);
      const words = engine.sitting.value.words;
      expect(words).toBe(doc.tokens.length);
      engine.seekToToken(0);
      engine.play();
      runToStop(engine);
      expect(engine.sitting.value.words).toBe(words);
      expect(engine.completion.value).toMatchObject({ words, tier: completionTier(words) });
      const msgs = send.mock.calls.map((c) => c[0] as unknown as { type: string; words: number; finished?: boolean });
      const stats = msgs.filter((m) => m.type === 'NOVA_STATS_ADD');
      expect(stats.reduce((a, m) => a + m.words, 0)).toBe(words);
      expect(stats.filter((m) => m.finished).length).toBe(1);
      send.mockRestore();
    });
  });
});

describe('read tracker', () => {
  it('de-duplicates tokens', () => {
    const t = new ReadTracker();
    t.reset(100);
    const all = () => true;
    expect(t.advance(0, 10, 'paced', 0, all)).toBe(10);
    expect(t.advance(5, 15, 'paced', 0, all)).toBe(5);
    expect(t.words).toBe(15);
  });

  it('caps scrolling at the reading-speed limit of elapsed time', () => {
    const t = new ReadTracker();
    t.reset(10_000);
    const all = () => true;
    t.advance(0, 0, 'scroll', 0, all);
    // one second later, a fling across 5,000 words
    expect(t.advance(0, 5000, 'scroll', 1000, all)).toBe(Math.floor(SCROLL_WPM_CAP / 60));
    // a minute of slow reading later, a screen of 250 words counts in full
    expect(t.advance(5000, 5250, 'scroll', 61_000, all)).toBe(250);
  });

  it('reports deltas once', () => {
    const t = new ReadTracker();
    t.reset(50);
    t.advance(0, 20, 'paced', 0, () => true);
    t.addActiveMs(4000);
    expect(t.takeDelta()).toEqual({ words: 20, activeMs: 4000 });
    expect(t.takeDelta()).toEqual({ words: 0, activeMs: 0 });
  });

  it('tiers by words read', () => {
    expect(completionTier(100)).toBe(0);
    expect(completionTier(300)).toBe(1);
    expect(completionTier(2000)).toBe(2);
    expect(completionTier(5000)).toBe(3);
  });
});

describe('statistics store', () => {
  it('rolls days into weeks (from Monday), months and totals, with a speed trend', () => {
    // Wednesday 2026-12-16
    const now = new Date(2026, 11, 16, 15, 0);
    let s = emptyStats();
    const add = (d: Date, words: number, ms: number, finished = false) => {
      s = applyStatsDelta(s, { day: dayKey(d), words, activeMs: ms, finished }, now);
    };
    add(new Date(2026, 11, 16), 300, 60_000, true); // today
    add(new Date(2026, 11, 14), 200, 60_000); // Monday
    add(new Date(2026, 11, 13), 100, 30_000); // Sunday: last week
    add(new Date(2026, 10, 30), 50, 0); // last month
    const sum = summarizeStats(s, now);
    expect(sum.today).toEqual({ w: 300, ms: 60_000, f: 1 });
    expect(sum.week.w).toBe(500);
    expect(sum.month.w).toBe(600);
    expect(sum.total.w).toBe(650);
    expect(sum.trend).toHaveLength(30);
    expect(sum.trend.at(-1)).toEqual({ day: '2026-12-16', words: 300, wpm: 300 });
    expect(sum.trend.find((t) => t.day === '2026-11-30')?.wpm).toBeNull();
  });

  it('folds days older than the retention window into their month', () => {
    const now = new Date(2026, 11, 16);
    let s = applyStatsDelta(emptyStats(), { day: '2025-01-10', words: 40, activeMs: 1000 }, new Date(2025, 0, 10));
    s = applyStatsDelta(s, { day: dayKey(now), words: 10, activeMs: 0 }, now);
    expect(s.days['2025-01-10']).toBeUndefined();
    expect(s.months['2025-01']).toEqual({ w: 40, ms: 1000, f: 0 });
    expect(s.total.w).toBe(50);
  });
});
