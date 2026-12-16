import { useEffect, useRef } from 'preact/hooks';
import type { IReaderEngine } from '../../shared/types';
import {
  celebrationIntensity,
  createBurn,
  createConfetti,
  readPalette,
  rng,
  type Celebration,
  type RuleGeometry,
} from './celebrate';

/** Reduced motion: how long the still frame stays */
const STILL_MS = 2500;

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * The rule to burn along: the long-tier rule under the text when it is on screen;
 * otherwise a rule of the same size where the long tier's band would put it (centred,
 * near the foot of the reading area), drawn by the canvas alone.
 */
export function findRule(shell: HTMLElement, canvasRect: DOMRect): { rule: RuleGeometry; el: HTMLElement | null } {
  const ruleEl = shell.querySelector<HTMLElement>('.nova-completion-rule');
  if (ruleEl) {
    // layout width, not the rect: the rule is still at scaleX(0) when its draw-in starts
    const r = ruleEl.getBoundingClientRect();
    const width = ruleEl.offsetWidth;
    if (width > 0 && r.top >= canvasRect.top && r.bottom <= canvasRect.bottom) {
      const x0 = r.left - canvasRect.left;
      return { rule: { x0, x1: x0 + width, y: r.top - canvasRect.top }, el: ruleEl };
    }
  }
  const w = canvasRect.width;
  const len = Math.max(120, Math.min(440, w - 48) - 28);
  const x0 = Math.round((w - len) / 2);
  return { rule: { x0, x1: x0 + len, y: Math.round(canvasRect.height - 110) }, el: null };
}

/**
 * Canvas over the whole reader that plays the finishing effect chosen in
 * `completionEffect` when the engine reports a completion. Never takes pointer events.
 */
export function CelebrationLayer({ engine }: { engine: IReaderEngine }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const played = useRef<number | null>(null);
  const event = engine.completion.value;
  const settings = engine.settings.value;
  const effect = settings.completionReward ? settings.completionEffect : 'off';

  useEffect(() => {
    if (!event || event.tier === 0 || effect === 'off' || played.current === event.seq) return;
    played.current = event.seq;
    const canvas = canvasRef.current;
    const shell = canvas?.parentElement;
    const g = canvas?.getContext('2d');
    // Whatever waits for the celebration (the section chooser) goes ahead when it ends
    const done = () => engine.completionShown();
    if (!canvas || !shell || !g) {
      done();
      return;
    }

    let raf = 0;
    let timer = 0;
    let cancelled = false;
    let ruleEl: HTMLElement | null = null;
    const restoreRule = () => {
      if (ruleEl) delete ruleEl.dataset.novaBurning;
      shell.style.removeProperty('--nova-completion-text-delay');
      ruleEl = null;
    };
    const clear = () => {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, canvas.width, canvas.height);
    };

    // wait one frame so the long-tier rule is laid out
    raf = requestAnimationFrame(() => {
      if (cancelled) return;
      const box = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      const pal = readPalette(shell);
      const i = celebrationIntensity(event.words);
      const env = { i, words: event.words, w: box.width, h: box.height, r: rng(event.seq * 977 + event.words), rule: { x0: 0, x1: 0, y: 0 } };
      let fx: Celebration;
      if (effect === 'burn') {
        const found = findRule(shell, box);
        env.rule = found.rule;
        fx = createBurn(env, pal, canvas.ownerDocument);
        // the canvas draws the rule; the CSS one shows again once the effect is done,
        // and the numbers text waits until the number has scattered
        ruleEl = found.el;
        if (ruleEl) {
          ruleEl.dataset.novaBurning = 'true';
          shell.style.setProperty('--nova-completion-text-delay', `${Math.round((fx.ruleBack ?? fx.T) * 1000)}ms`);
        }
      } else {
        fx = createConfetti(env, pal);
      }
      canvas.dataset.novaFx = effect;
      canvas.dataset.novaIntensity = i.toFixed(3);
      if (fx.numberBox) {
        canvas.dataset.novaNumber = JSON.stringify({ ...fx.numberBox, px: fx.numberPx, ruleEnd: env.rule.x1 });
      } else delete canvas.dataset.novaNumber;

      if (prefersReducedMotion()) {
        for (let t = 0; t < fx.still; t += 1 / 60) fx.step(1 / 60, t);
        clear();
        fx.draw(g, fx.still, dpr);
        g.globalAlpha = 1;
        // a still frame: nothing to wait for
        done();
        timer = window.setTimeout(() => {
          clear();
          restoreRule();
        }, STILL_MS);
        return;
      }

      const t0 = performance.now();
      let last = t0;
      const frame = (now: number) => {
        if (cancelled) return;
        const t = (now - t0) / 1000;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        if (ruleEl && fx.ruleBack !== undefined && t >= fx.ruleBack) restoreRule();
        if (t >= fx.T) {
          clear();
          restoreRule();
          done();
          return;
        }
        clear();
        fx.step(dt, t);
        fx.draw(g, t, dpr);
        g.globalAlpha = 1;
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      clear();
      restoreRule();
      done();
    };
  }, [event?.seq, effect]);

  return <canvas ref={canvasRef} class="nova-celebration" aria-hidden="true" />;
}
