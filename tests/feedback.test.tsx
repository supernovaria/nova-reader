import { render } from 'preact';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderEngine } from '../src/engine/reader-engine';
import { assembleDocument } from '../src/ingestion/assemble';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import type { DocSection, NovaDocument, NudgeEvent } from '../src/shared/types';
import { resetDbConnectionForTest } from '../src/storage/idb-store';
import { disposeSettingsStore, updateSettings } from '../src/storage/settings-store';
import { BACK_LABELS } from '../src/shared/types';
import { celebrationIntensity, CompletionReward } from '../src/ui/feedback/CompletionReward';
import { resetBlinkHintForTests } from '../src/ui/feedback/NudgeCue';
import { summarizeStats, type StoredStats } from '../src/ui/feedback/reading-stats';
import { StatsView } from '../src/ui/feedback/StatsView';
import { keyHelpOpen } from '../src/ui/overlay-state';
import { ReaderApp } from '../src/ui/ReaderApp';

function buildDoc(): NovaDocument {
  const html = `<!doctype html><html><head><title>Feedback</title></head><body><article>
    <h1>Main</h1>
    <p>Careful reading builds durable mental models. Every sentence carries signal.</p>
    <h2>References</h2>
    <p>Smith, J. A paper about things. Journal of Things, 2020.</p>
  </article></body></html>`;
  return assembleDocument(ingestHtml(html, { url: 'https://example.com/f', title: 'Feedback', sourceType: 'webpage' }));
}

async function flushUi(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
}

function press(key: string, type: 'keydown' | 'keyup' = 'keydown', extra: KeyboardEventInit = {}): KeyboardEvent {
  const e = new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...extra });
  window.dispatchEvent(e);
  return e;
}

function setNudge(engine: ReaderEngine, ev: NudgeEvent): void {
  (engine as unknown as { _nudge: { value: NudgeEvent | null } })._nudge.value = ev;
}

describe('bar and feedback (S4)', () => {
  let container: HTMLDivElement;
  let engine: ReaderEngine;

  beforeAll(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
      Element.prototype.scrollIntoView = vi.fn();
    }
    if (typeof Range !== 'undefined') {
      if (!Range.prototype.getClientRects) Range.prototype.getClientRects = (() => []) as unknown as () => DOMRectList;
      if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    }
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: (query: string) => ({
          matches: false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }),
      });
    }
  });

  beforeEach(async () => {
    await resetDbConnectionForTest();
    updateSettings({ ...DEFAULT_SETTINGS, theme: 'light', defaultMode: 'rsvp', wpm: 300 });
    resetBlinkHintForTests(true);
    keyHelpOpen.value = false;
    container = document.createElement('div');
    document.body.appendChild(container);
    engine = new ReaderEngine();
    await engine.loadDocument(buildDoc(), 0);
  });

  afterEach(async () => {
    render(null, container);
    container.remove();
    engine.dispose();
    disposeSettingsStore();
    await resetDbConnectionForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('flashes the new mode pill and the WPM readout only when a key changed them', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();

    // Pointer: no flash
    const guidedBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.nova-mode-btn')).find(
      (b) => b.textContent?.startsWith('Guided'),
    )!;
    guidedBtn.click();
    engine.signalFlash('mode', 'pointer');
    await flushUi();
    expect(container.querySelector('.nova-mode-btn.is-key-flash')).toBeNull();

    // Key: the newly active pill flashes, and only it
    press('3');
    await flushUi();
    const flashed = container.querySelectorAll('.nova-mode-btn.is-key-flash');
    expect(flashed).toHaveLength(1);
    expect(flashed[0].textContent).toContain('Split');
    expect(flashed[0].classList.contains('is-active')).toBe(true);
    expect(container.querySelector('.nova-wpm-readout.is-key-flash')).toBeNull();

    // A second key press restarts it on a fresh element
    press('2');
    await flushUi();
    const again = container.querySelector('.nova-mode-btn.is-key-flash');
    expect(again?.textContent).toContain('Guided');
    expect(again).not.toBe(flashed[0]);

    press('d');
    await flushUi();
    expect(container.querySelector('.nova-wpm-readout.is-key-flash')).not.toBeNull();

    // Off when key feedback is off
    updateSettings({ keyFeedback: false });
    await flushUi();
    expect(container.querySelector('.is-key-flash')).toBeNull();
  });

  it('names the current keys in tooltips and shows caps while the shortcut table is open', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const bar = container.querySelector('.nova-control-bar')!;
    const slower = container.querySelector<HTMLButtonElement>('[aria-label="Decrease speed"]')!;
    expect(slower.title).toMatch(/\(s or ,\)$/i);
    expect(bar.classList.contains('is-hints')).toBe(false);
    keyHelpOpen.value = true;
    await flushUi();
    expect(bar.classList.contains('is-hints')).toBe(true);
    expect(slower.querySelectorAll('.nova-key-cap')).toHaveLength(2);
    updateSettings({ showKeyHints: false });
    await flushUi();
    expect(bar.classList.contains('is-hints')).toBe(false);
  });

  it('labels Go back with what it returns from', () => {
    expect(BACK_LABELS.search).toBe('Back to before search');
    expect(BACK_LABELS.link).toBe('Back to before link jump');
  });

  it('section card: arrows move the selection, Enter reads it, Esc closes', async () => {
    const sections: DocSection[] = [
      { id: 'a', kind: 'references', title: 'References', startToken: 10, endToken: 20, words: 48 },
      { id: 'b', kind: 'appendix', title: 'Appendix A', startToken: 20, endToken: 30, words: 1240 },
      { id: 'c', kind: 'comments', title: 'Comments', startToken: 30, endToken: 40, words: 300 },
    ];
    const playSection = vi.spyOn(engine, 'playSection');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    engine.sectionPrompt.value = { sections, selected: 0 };
    await flushUi();

    const selectedTitle = () => container.querySelector('.nova-section-row.is-selected .nova-section-title')?.textContent;
    expect(container.querySelectorAll('.nova-section-row')).toHaveLength(3);
    expect(selectedTitle()).toBe('References');
    expect(container.querySelector('.nova-section-row .nova-section-meta')?.textContent).toMatch(/48 words · \d+ min/);

    press('ArrowDown');
    await flushUi();
    expect(selectedTitle()).toBe('Appendix A');
    press('ArrowRight');
    await flushUi();
    expect(selectedTitle()).toBe('Comments');
    press('ArrowUp');
    await flushUi();
    expect(selectedTitle()).toBe('Appendix A');

    const playing = engine.playing.value;
    press('Enter');
    await flushUi();
    expect(playSection).toHaveBeenCalledWith('b');
    expect(engine.playing.value).toBe(playing);

    engine.sectionPrompt.value = { sections, selected: 2 };
    await flushUi();
    press('Escape');
    await flushUi();
    expect(engine.sectionPrompt.value).toBeNull();
    expect(container.querySelector('.nova-section-card')).toBeNull();
  });

  it('rest card: a tap of Space neither skips it nor reaches play/pause; a full hold does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const resolveNudge = vi.fn();
    (engine as unknown as { finishRest: typeof resolveNudge }).finishRest = resolveNudge;
    const toggle = vi.spyOn(engine, 'togglePause');
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    setNudge(engine, { seq: 1, kind: 'rest', holdMs: 5000 });
    await vi.advanceTimersByTimeAsync(20);

    const card = () => container.querySelector('.nova-rest-card');
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain('Look far away');
    expect(card()!.textContent).toContain('Hold Space for 5 s or press Esc to skip');
    expect(container.querySelector('.nova-rest-count')?.textContent).toBe('20');

    // Tap
    press(' ');
    await vi.advanceTimersByTimeAsync(300);
    press(' ', 'keyup');
    await vi.advanceTimersByTimeAsync(5000);
    expect(card()).not.toBeNull();
    expect(toggle).not.toHaveBeenCalled();
    expect(resolveNudge).not.toHaveBeenCalled();
    // Whole seconds only
    expect(container.querySelector('.nova-rest-count')?.textContent).toMatch(/^\d+$/);

    // Hold 4.9 s: still there
    press(' ');
    await vi.advanceTimersByTimeAsync(4900);
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain('Keep holding');
    expect(container.querySelector('.nova-rest-card [class*="bar"]')).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect(card()).toBeNull();
    expect(resolveNudge).toHaveBeenCalledWith('skipped');
    press(' ', 'keyup');
    expect(toggle).not.toHaveBeenCalled();
  });

  it('rest card: Esc closes it as a skip', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const finishRest = vi.fn();
    (engine as unknown as { finishRest: typeof finishRest }).finishRest = finishRest;
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    setNudge(engine, { seq: 1, kind: 'rest', holdMs: 5000 });
    await vi.advanceTimersByTimeAsync(20);
    expect(container.querySelector('.nova-rest-card')).not.toBeNull();
    press('Escape');
    await vi.advanceTimersByTimeAsync(20);
    expect(container.querySelector('.nova-rest-card')).toBeNull();
    expect(finishRest).toHaveBeenCalledWith('skipped');
  });

  it('rest card ends by itself after the countdown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const resolveNudge = vi.fn();
    (engine as unknown as { finishRest: typeof resolveNudge }).finishRest = resolveNudge;
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    setNudge(engine, { seq: 7, kind: 'rest', holdMs: 5000 });
    await vi.advanceTimersByTimeAsync(21000);
    expect(container.querySelector('.nova-rest-card')).toBeNull();
    expect(resolveNudge).toHaveBeenCalledWith('completed');
  });

  it('blink nudge fades the reading word out and back in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ blinkNudgeFadeOutMs: 250, blinkNudgeHoldMs: 400, blinkNudgeFadeInMs: 250 });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    resetBlinkHintForTests(false);
    setNudge(engine, { seq: 2, kind: 'blink', holdMs: 900 });
    // Effects run after paint (Preact falls back to a 100 ms timer)
    await vi.advanceTimersByTimeAsync(110);
    const viewport = container.querySelector('.nova-stage-viewport')!;
    expect(viewport.getAttribute('data-nova-blink')).toBe('out');
    expect(container.querySelector('.nova-blink-hint.is-on')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(viewport.getAttribute('data-nova-blink')).toBe('in');
    await vi.advanceTimersByTimeAsync(260);
    expect(viewport.hasAttribute('data-nova-blink')).toBe(false);
  });

  it('the blink hint goes away after the engine clears the nudge, and retires after two blinks', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ blinkNudgeFadeOutMs: 250, blinkNudgeHoldMs: 400, blinkNudgeFadeInMs: 250 });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    resetBlinkHintForTests(false);
    setNudge(engine, { seq: 11, kind: 'blink', holdMs: 900 });
    await vi.advanceTimersByTimeAsync(110);
    expect(container.querySelector('.nova-blink-hint.is-on')).not.toBeNull();
    // The engine drops the blink when it ends: this used to cancel the hint's hide timer
    (engine as unknown as { _nudge: { value: NudgeEvent | null } })._nudge.value = null;
    await vi.advanceTimersByTimeAsync(110);
    await vi.advanceTimersByTimeAsync(2600);
    expect(container.querySelector('.nova-blink-hint.is-on')).toBeNull();
    // The second blink shows it once more; it then retires (two uses)
    setNudge(engine, { seq: 12, kind: 'blink', holdMs: 900 });
    await vi.advanceTimersByTimeAsync(110);
    expect(container.querySelector('.nova-blink-hint.is-on')).not.toBeNull();
    (engine as unknown as { _nudge: { value: NudgeEvent | null } })._nudge.value = null;
    await vi.advanceTimersByTimeAsync(2800);
    expect(container.querySelector('.nova-blink-hint.is-on')).toBeNull();
    setNudge(engine, { seq: 13, kind: 'blink', holdMs: 900 });
    await vi.advanceTimersByTimeAsync(110);
    expect(container.querySelector('.nova-blink-hint.is-on')).toBeNull();
  });

  it('blink nudge in the flash style lightens the reading area and clears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ blinkNudgeStyle: 'flash' });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    resetBlinkHintForTests(true);
    setNudge(engine, { seq: 3, kind: 'blink', holdMs: 320 });
    await vi.advanceTimersByTimeAsync(110);
    const viewport = container.querySelector('.nova-stage-viewport')!;
    expect(container.querySelector('.nova-blink-flash')).not.toBeNull();
    expect(viewport.getAttribute('data-nova-blink-style')).toBe('flash');
    expect(viewport.getAttribute('data-nova-blink')).toBe('out');
    expect((viewport as HTMLElement).style.getPropertyValue('--nova-blink-out')).toBe('80ms');
    await vi.advanceTimersByTimeAsync(140);
    expect(viewport.getAttribute('data-nova-blink')).toBe('in');
    await vi.advanceTimersByTimeAsync(190);
    expect(viewport.hasAttribute('data-nova-blink')).toBe(false);
    expect(viewport.hasAttribute('data-nova-blink-style')).toBe(false);
    updateSettings({ blinkNudgeStyle: 'fade' });
  });

  it('blink nudge in the inverted style uses the flash timing and the opposite colour', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ blinkNudgeStyle: 'flash-invert' });
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    resetBlinkHintForTests(true);
    setNudge(engine, { seq: 4, kind: 'blink', holdMs: 320 });
    await vi.advanceTimersByTimeAsync(110);
    const viewport = container.querySelector('.nova-stage-viewport')!;
    expect(viewport.getAttribute('data-nova-blink-style')).toBe('flash-invert');
    expect((viewport as HTMLElement).style.getPropertyValue('--nova-blink-out')).toBe('80ms');
    await vi.advanceTimersByTimeAsync(330);
    expect(viewport.hasAttribute('data-nova-blink-style')).toBe(false);
    updateSettings({ blinkNudgeStyle: 'fade' });
  });

  it('the ( ) button and the a key toggle dim asides', async () => {
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    await flushUi();
    const btn = container.querySelector<HTMLButtonElement>('button[aria-label="Dim asides"]')!;
    expect(btn).not.toBeNull();
    const before = engine.settings.value.dimAsides;
    btn.click();
    await flushUi();
    expect(engine.settings.value.dimAsides).toBe(!before);
    press('a');
    await flushUi();
    expect(engine.settings.value.dimAsides).toBe(before);
  });

  it('try blink nudge fires one cue now without moving the cursor', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    updateSettings({ blinkNudgeStyle: 'flash' });
    await engine.loadDocument(buildDoc(), 3);
    const before = engine.currentIndex.value;
    const seq = engine.nudge.value?.seq ?? 0;
    engine.tryBlinkNudge();
    expect(engine.nudge.value).toMatchObject({ kind: 'blink', holdMs: 320 });
    expect(engine.nudge.value!.seq).toBe(seq + 1);
    expect(engine.currentIndex.value).toBe(before);
    expect(engine.playing.value).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(engine.nudge.value).toBeNull();
    expect(engine.currentIndex.value).toBe(before);
    updateSettings({ blinkNudgeStyle: 'fade' });
  });

  it('completion: tiers render their own marks and the celebration slot scales', async () => {
    const celebrate = vi.fn();
    render(<ReaderApp engine={engine} rootNode={document} surface="tab" />, container);
    // Tier 1: glow on the progress line only
    engine.completion.value = { seq: 1, words: 200, tier: 1 };
    await flushUi();
    expect(container.querySelector('.nova-progress-fill.is-complete-glow')).not.toBeNull();
    expect(container.querySelector('.nova-hud-reward-line')).toBeNull();
    expect(container.querySelector('.nova-completion-inline')).toBeNull();
    // Tier 2: the HUD line
    engine.completion.value = { seq: 2, words: 1240, tier: 2 };
    await flushUi();
    expect(container.querySelector('.nova-hud-reward-line')?.textContent).toContain(`${(1240).toLocaleString()} words`);
    expect(container.querySelector('.nova-completion-inline')).toBeNull();
    // Tier 3: the inline rule and text
    engine.completion.value = { seq: 3, words: 3480, tier: 3 };
    await flushUi();
    expect(container.querySelector('.nova-completion-inline')?.textContent).toContain(`${(3480).toLocaleString()} words`);
    // Off
    updateSettings({ completionReward: false });
    await flushUi();
    expect(container.querySelector('.nova-completion-inline')).toBeNull();
    expect(container.querySelector('.is-complete-glow')).toBeNull();

    render(null, container);
    updateSettings({ completionReward: true });
    engine.completion.value = { seq: 4, words: 6000, tier: 3 };
    render(<CompletionReward engine={engine} celebrate={celebrate} />, container);
    await flushUi();
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(celebrate.mock.calls[0][0]).toBeCloseTo(celebrationIntensity(6000));
    expect(celebrationIntensity(3000)).toBeCloseTo(0.5);
    expect(celebrationIntensity(0)).toBe(0);
  });

  it('statistics: Monday weeks, 30 days of bars and the weekly speed line', async () => {
    const now = new Date(2026, 11, 16, 12); // Wednesday
    const stats: StoredStats = {
      v: 1,
      total: 50000,
      days: {
        '2026-12-16': { w: 1000, ms: 240000 },
        '2026-12-14': { w: 500, ms: 120000 }, // Monday
        '2026-12-13': { w: 700, ms: 180000 }, // Sunday, last week
        '2026-12-01': { w: 300, ms: 60000 },
        '2026-11-20': { w: 400, ms: 100000 },
      },
      months: {},
    };
    const s = summarizeStats(stats, now);
    expect(s.today).toBe(1000);
    expect(s.week).toBe(1500);
    expect(s.month).toBe(2500);
    expect(s.last30).toHaveLength(30);
    expect(s.last30[29]).toEqual({ key: '2026-12-16', words: 1000 });
    expect(s.weeklyWpm[7]).toBe(Math.round(1500 / 6));
    expect(s.weeklyWpm[6]).toBe(Math.round(700 / 3));

    render(<StatsView stats={stats} now={now} width={300} />, container);
    await flushUi();
    expect(container.querySelector('.nova-stats-nums')?.textContent).toContain(`Week ${(1500).toLocaleString()}`);
    expect(container.querySelectorAll('.nova-stats-bar')).toHaveLength(30);
    expect(container.querySelector('.nova-stats-bar.is-today')).not.toBeNull();
    expect(container.querySelector('.nova-stats-line')).not.toBeNull();
    expect(container.textContent).not.toMatch(/streak/i);
  });
});
