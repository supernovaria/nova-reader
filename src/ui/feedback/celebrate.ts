/**
 * Finishing effect drawn on a canvas over the reading area, ported from the round C3
 * gallery (owner picks 25C "burn" and 24A "confetti" at 1.3x).
 *
 * burn:     the red end rule draws in left to right with a lively, spark-streaking
 *           burning edge and stays; at its end point a short upward fountain lands as
 *           the words-read number, centred on that end point, which then breaks into
 *           rising sparks.
 * confetti: a muted-palette confetti burst from the bottom centre.
 *
 * One input, intensity 0..1 (see celebrationIntensity), scales everything. All effects
 * end by 2.5 s. Under reduced motion one still frame is shown for 2.5 s instead.
 */

export type CompletionEffect = 'burn' | 'confetti' | 'off';

export interface RuleGeometry {
  x0: number;
  x1: number;
  /** top of the 1 px rule, canvas CSS px */
  y: number;
}

export interface CelebrationEnv {
  /** 0..1 */
  i: number;
  words: number;
  /** canvas size in CSS px */
  w: number;
  h: number;
  rule: RuleGeometry;
  r: () => number;
}

export interface Celebration {
  /** total length, seconds */
  T: number;
  /** when the real (CSS) rule may show again, seconds; burn only */
  ruleBack?: number;
  /** a good moment for the reduced-motion still */
  still: number;
  /** words-read number size in px (0 = skipped); burn only */
  numberPx: number;
  /** number box, canvas CSS px (burn only, when drawn) */
  numberBox?: { x: number; y: number; w: number; h: number };
  step(dt: number, t: number): void;
  draw(g: CanvasRenderingContext2D, t: number, dpr: number): void;
}

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ---- intensity <-> words (piecewise log, as in the gallery) -------------------------
const PTS: readonly [number, number][] = [
  [50, 0],
  [300, 0.1],
  [3000, 0.5],
  [15000, 1],
];

/** Words read this sitting -> 0..1 (300 ≈ 0.1, 3,000 ≈ 0.5, 15,000+ = 1) */
export function celebrationIntensity(words: number): number {
  if (!Number.isFinite(words) || words <= PTS[0][0]) return 0;
  if (words >= 15000) return 1;
  for (let k = 1; k < PTS.length; k++) {
    if (words <= PTS[k][0]) {
      const [w0, i0] = PTS[k - 1];
      const [w1, i1] = PTS[k];
      return lerp(i0, i1, Math.log(words / w0) / Math.log(w1 / w0));
    }
  }
  return 1;
}

/** Below this intensity the number is skipped and only sparks fly */
export const NUMBER_MIN_INTENSITY = 0.15;

/** Everything that scales with intensity, in one place */
export function burnParams(i: number) {
  return {
    num: i >= NUMBER_MIN_INTENSITY ? Math.round(20 + (36 * (i - NUMBER_MIN_INTENSITY)) / (1 - NUMBER_MIN_INTENSITY)) : 0,
    fly: 0.36 + 0.08 * i,
    hold: 0.12 + 0.22 * i,
    disp: 0.25 + 0.08 * i,
    loose: Math.round(5 + 40 * i),
    life: 0.3 + 0.5 * i,
    glow: 2.5 + 3.5 * i,
  };
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bezier(x1: number, y1: number, x2: number, y2: number) {
  const B = (t: number, a: number, b: number) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
  return (x: number) => {
    let lo = 0;
    let hi = 1;
    let t = x;
    for (let k = 0; k < 24; k++) {
      t = (lo + hi) / 2;
      if (B(t, x1, x2) < x) lo = t;
      else hi = t;
    }
    return B(t, y1, y2);
  };
}
const ruleEase = bezier(0.4, 0, 0.2, 1);

// ---- theme colours, resolved for canvas -----------------------------------------------
type RGB = [number, number, number];

/** rgb(), rgba(), #hex or color(srgb r g b) -> RGB 0..255 */
export function parseColor(s: string): RGB {
  s = s.trim();
  if (s[0] === '#') {
    const x = s.length === 4 ? s.slice(1).split('').map((c) => c + c).join('') : s.slice(1);
    return [0, 2, 4].map((k) => parseInt(x.slice(k, k + 2), 16)) as RGB;
  }
  const srgb = s.match(/color\(srgb\s+([^)]+)\)/);
  if (srgb) return srgb[1].split(/[ ,/]+/).slice(0, 3).map((v) => Math.round(Number(v) * 255)) as RGB;
  const m = s.match(/rgba?\(([^)]+)\)/);
  return m ? (m[1].split(/[ ,/]+/).slice(0, 3).map(Number) as RGB) : [128, 128, 128];
}
const mix = (a: RGB, b: RGB, t: number): RGB => a.map((v, k) => v + (b[k] - v) * t) as RGB;
const css = (c: RGB) => `rgb(${c.map((v) => Math.round(v)).join(',')})`;

export interface Palette {
  orp: string;
  muted: string[];
  heat: string[];
  hotRGB: string;
}

/** Resolve the theme tokens through a probe element (works for color-mix tokens and in shadow roots) */
export function readPalette(host: HTMLElement): Palette {
  const probe = host.ownerDocument.createElement('span');
  probe.style.display = 'none';
  host.appendChild(probe);
  const v = (name: string): RGB => {
    probe.style.color = `var(${name})`;
    return parseColor(getComputedStyle(probe).color);
  };
  const bg = v('--nova-bg');
  const orp = v('--nova-orp');
  const muted = v('--nova-text-muted');
  const faint = v('--nova-text-faint');
  const gold = v('--nova-hl-saved-bg');
  probe.remove();
  // ember heat ramp: 0 = cooled into the page, 0.5 = accent red, 1 = hot amber
  // (darker amber on light pages so it still reads)
  const lightPage = bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 > 128;
  const hot: RGB = lightPage ? [226, 124, 36] : [255, 205, 130];
  const cold = mix(orp, bg, lightPage ? 0.7 : 0.62);
  return {
    orp: css(orp),
    muted: [css(orp), css(mix(gold, muted, 0.3)), css(mix(orp, bg, 0.45)), css(muted), css(mix(faint, bg, 0.15))],
    heat: Array.from({ length: 21 }, (_, k) => {
      const x = k / 20;
      return css(x < 0.5 ? mix(cold, orp, x * 2) : mix(orp, hot, (x - 0.5) * 2));
    }),
    hotRGB: hot.map(Math.round).join(','),
  };
}

// ---- 24A: confetti --------------------------------------------------------------------
const CONFETTI_BOOST = 1.3;

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  rot: number;
  vr: number;
  flip: number;
  vf: number;
  col: string;
  t0: number;
  sway: number;
}

export function createConfetti(e: CelebrationEnv, pal: Palette): Celebration {
  const { i, r, w, h } = e;
  const delay = 0.3;
  const dur = 0.9 + 1.2 * i;
  const T = delay + dur;
  const k = CONFETTI_BOOST;
  const n = Math.round((10 + 150 * i) * k);
  const half = ((16 + 38 * i) * (1 + 0.35 * (k - 1)) * Math.PI) / 180;
  const ncol = 2 + Math.round(3 * i);
  const H = h * (0.28 + 0.42 * i);
  const v0 = Math.sqrt(2 * 900 * H) * 1.35;
  const ps: ConfettiPiece[] = Array.from({ length: n }, () => {
    const a = -Math.PI / 2 + (r() * 2 - 1) * half;
    const v = v0 * (0.55 + 0.5 * r());
    return {
      x: w / 2 + (r() - 0.5) * 16,
      y: h + 6,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      w: 4 + r() * 3.5,
      h: 2.4 + r() * 1.8,
      rot: r() * TAU,
      vr: (r() - 0.5) * 10,
      flip: r() * TAU,
      vf: 6 + r() * 8,
      col: pal.muted[Math.floor(r() * ncol)],
      t0: delay + r() * 0.08,
      sway: r() * TAU,
    };
  });
  return {
    T,
    still: 0.42 * T,
    numberPx: 0,
    step(dt, t) {
      for (const p of ps) {
        if (t < p.t0) continue;
        const damp = Math.exp(-1.6 * dt);
        p.vx *= damp;
        p.vy = p.vy * damp + 900 * dt;
        if (p.vy > 140) p.vy = 140;
        p.x += (p.vx + Math.sin(t * 5 + p.sway) * 18) * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        p.flip += p.vf * dt;
      }
    },
    draw(g, t, dpr) {
      const env = clamp((T - t) / (0.35 * dur), 0, 1);
      for (const p of ps) {
        if (t < p.t0) continue;
        const c = Math.cos(p.rot);
        const s = Math.sin(p.rot);
        const sy = Math.cos(p.flip);
        g.globalAlpha = env * clamp((t - p.t0) / 0.06, 0, 1);
        g.fillStyle = p.col;
        g.setTransform(dpr * c, dpr * s, -dpr * s * sy, dpr * c * sy, dpr * p.x, dpr * p.y);
        g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
    },
  };
}

// ---- 25C: burning rule, fountain into the number ----------------------------------------
interface Ember {
  t0: number;
  x: number;
  y: number;
  s: number;
  vx: number;
  vy: number;
  life: number;
}

interface NumberDot {
  tx: number;
  ty: number;
  dx: number;
  dy: number;
  sx: number;
  sy: number;
  vx: number;
  vy: number;
  t0: number;
  D: number;
}

interface Glyphs {
  pts: [number, number][];
  w: number;
  h: number;
  rad: number;
}

const glyphCache = new Map<string, Glyphs>();

function glyphPoints(doc: Document, text: string, fs: number): Glyphs | null {
  const key = `${text}|${fs}`;
  const hit = glyphCache.get(key);
  if (hit) return hit;
  const font = `700 ${fs}px "Atkinson Hyperlegible Next", system-ui, sans-serif`;
  const oc = doc.createElement('canvas');
  const og = oc.getContext('2d', { willReadFrequently: true });
  if (!og) return null;
  og.font = font;
  const tw = Math.ceil(og.measureText(text).width) + 6;
  const th = Math.ceil(fs * 1.5);
  oc.width = tw;
  oc.height = th;
  og.font = font;
  og.textBaseline = 'middle';
  og.fillStyle = '#000';
  og.fillText(text, 3, th / 2);
  const d = og.getImageData(0, 0, tw, th).data;
  const step = clamp(fs / 20, 1.4, 2.8);
  const pts: [number, number][] = [];
  let mx = 1e9;
  let my = 1e9;
  let Mx = -1;
  let My = -1;
  for (let yy = step / 2; yy < th; yy += step) {
    for (let xx = step / 2; xx < tw; xx += step) {
      if (d[(Math.floor(yy) * tw + Math.floor(xx)) * 4 + 3] > 110) {
        pts.push([xx, yy]);
        mx = Math.min(mx, xx);
        my = Math.min(my, yy);
        Mx = Math.max(Mx, xx);
        My = Math.max(My, yy);
      }
    }
  }
  if (!pts.length) return null;
  const out: Glyphs = { pts: pts.map(([a, b]) => [a - mx, b - my]), w: Mx - mx, h: My - my, rad: clamp(step * 0.52, 0.75, 1.45) };
  glyphCache.set(key, out);
  return out;
}

/** Left edge of a number of width `w` centred on `ax`, kept inside the canvas */
export function centredNumberX(ax: number, w: number, canvasW: number, margin = 12): number {
  return clamp(ax - w / 2, margin, Math.max(margin, canvasW - margin - w));
}

export function createBurn(e: CelebrationEnv, pal: Palette, doc: Document): Celebration {
  const { i, r } = e;
  const p = burnParams(i);
  const { x0, x1, y } = e.rule;
  const L = x1 - x0;
  const yl = y + 0.5;
  const tD0 = 0.45;
  const tD1 = 1.1;
  const tB = tD1 + 0.02;
  const front = (t: number) => x0 + L * ruleEase(clamp((t - tD0) / (tD1 - tD0), 0, 1));
  const flyMul = 1.2;
  const heatCol = (x: number) => pal.heat[Math.round(clamp(x, 0, 1) * 20)];

  const dot = (g: CanvasRenderingContext2D, x: number, yy: number, rad: number, a: number, heat: number) => {
    if (a <= 0) return;
    g.globalAlpha = a;
    g.fillStyle = heatCol(heat);
    g.beginPath();
    g.arc(x, yy, rad, 0, TAU);
    g.fill();
  };
  const glow = (g: CanvasRenderingContext2D, x: number, yy: number, R: number, a: number) => {
    const gr = g.createRadialGradient(x, yy, 0, x, yy, R);
    gr.addColorStop(0, `rgba(${pal.hotRGB},1)`);
    gr.addColorStop(1, `rgba(${pal.hotRGB},0)`);
    g.globalAlpha = a;
    g.fillStyle = gr;
    g.fillRect(x - R, yy - R, 2 * R, 2 * R);
  };
  // a free ember: damped flight with a little lift, cooling as it goes, drawn as a short streak
  const ember = (g: CanvasRenderingContext2D, s: Ember, t: number) => {
    const tau = t - s.t0;
    const u = tau / s.life;
    if (u < 0 || u > 1) return;
    const k = 2.4;
    const f = (1 - Math.exp(-k * tau)) / k;
    const x = s.x + s.vx * f;
    const yy = s.y + s.vy * f - 10 * tau * tau;
    const ex = Math.exp(-k * tau);
    const vx = s.vx * ex;
    const vy = s.vy * ex - 20 * tau;
    g.globalAlpha = Math.pow(1 - u, 1.4) * 0.9;
    g.strokeStyle = heatCol(1 - 0.85 * u);
    g.lineWidth = s.s * 1.1 * (1 - 0.4 * u);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(x, yy);
    g.lineTo(x - vx * 0.03, yy - vy * 0.03);
    g.stroke();
  };
  // short upward fountain
  const burstV = (k = 1): [number, number] => {
    const a = -Math.PI / 2 + (r() * 2 - 1) * 0.5;
    const v = (170 + 190 * r()) * (0.6 + 0.4 * i) * k;
    return [Math.cos(a) * v, Math.sin(a) * v];
  };

  // embers shed by the burning edge while the rule draws
  const sheds: Ember[] = Array.from({ length: Math.round(6 + 50 * i) }, () => {
    const t0 = tD0 + 0.04 + r() * (tD1 - tD0 - 0.08);
    const a = -Math.PI / 2 + (r() - 0.5) * 0.9;
    const v = (60 + 110 * r()) * (0.6 + 0.6 * i);
    return { t0, x: front(t0), y: yl, s: 0.6 + 0.6 * r(), vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: p.life * (0.5 + 0.5 * r()) };
  });

  // the number: centred on the rule's end point, just under the rule
  let num: { dots: NumberDot[]; rad: number; box: { x: number; y: number; w: number; h: number } } | null = null;
  let tForm = tB + p.life;
  let tDisp = tForm;
  const G = p.num ? glyphPoints(doc, e.words.toLocaleString(), p.num) : null;
  if (G) {
    const nx = centredNumberX(x1, G.w, e.w);
    const top = y + 12;
    const dots = G.pts.map(([a, b]) => {
      const [vx, vy] = burstV();
      return {
        tx: nx + a,
        ty: top + b,
        dx: (r() - 0.5) * 70,
        dy: -(25 + 60 * r()),
        sx: x1,
        sy: yl,
        vx,
        vy,
        t0: tB + r() * 0.05,
        D: p.fly * flyMul * (0.85 + 0.3 * r()),
      };
    });
    num = { dots, rad: G.rad, box: { x: nx, y: top, w: G.w, h: G.h } };
    tForm = tB + 0.05 + p.fly * flyMul * 1.15;
    tDisp = tForm + p.hold;
  }
  // loose sparks thrown by the burst
  const nb = Math.round(p.loose * (num ? 0.35 : 1));
  const burst: Ember[] = Array.from({ length: nb }, () => {
    const [vx, vy] = burstV(0.8);
    return { x: x1, y: yl, t0: tB + r() * 0.04, vx, vy, life: p.life * (0.5 + 0.5 * r()), s: 0.6 + 0.5 * r() };
  });
  const T = Math.min(2.5, num ? tDisp + p.disp : tB + p.life + 0.05);

  return {
    T,
    ruleBack: T - 0.4,
    still: num ? tForm + p.hold * 0.5 : tB + 0.12,
    numberPx: num ? p.num : 0,
    numberBox: num?.box,
    step() {},
    draw(g, t, dpr) {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      // the rule itself (fades out at the very end, when the CSS rule takes over)
      const hx = front(t);
      if (t >= tD0 && hx > x0) {
        g.globalAlpha = clamp((T - t) / 0.3, 0, 1);
        g.fillStyle = pal.orp;
        g.fillRect(x0, y, hx - x0, 1);
      }
      // the burning leading edge: warm tail, flickering glow, hot core
      if (t >= tD0 && t < tB) {
        const inA = clamp((t - tD0) / 0.08, 0, 1);
        const fl = 0.78 + 0.22 * Math.sin(t * 47) * Math.sin(t * 31);
        const tl = 16 + 5 * p.glow;
        const gr = g.createLinearGradient(hx - tl, 0, hx, 0);
        gr.addColorStop(0, `rgba(${pal.hotRGB},0)`);
        gr.addColorStop(1, `rgba(${pal.hotRGB},0.95)`);
        g.globalAlpha = inA;
        g.fillStyle = gr;
        g.fillRect(hx - tl, yl - 0.75, tl, 1.5);
        glow(g, hx, yl, p.glow * 2.6, 0.6 * fl * inA);
        dot(g, hx, yl, 1.25, inA, 1);
      }
      for (const s of sheds) if (t >= s.t0) ember(g, s, t);
      const fl = (t - tB) / 0.3;
      if (fl > 0 && fl < 1) {
        glow(g, x1, yl, 12 + 14 * i, 0.55 * (1 - fl));
        dot(g, x1, yl, 1.6 * (1 - fl), 1 - fl, 1);
      }
      for (const s of burst) ember(g, s, t);
      if (!num) return;
      for (const q of num.dots) {
        if (t < q.t0) continue;
        if (t < tDisp) {
          // Hermite flight from the end point (initial fountain velocity) to its place in the number
          const s = clamp((t - q.t0) / q.D, 0, 1);
          const s2 = s * s;
          const s3 = s2 * s;
          const a = 2 * s3 - 3 * s2 + 1;
          const b = (s3 - 2 * s2 + s) * q.D;
          const c = -2 * s3 + 3 * s2;
          dot(
            g,
            a * q.sx + b * q.vx + c * q.tx,
            a * q.sy + b * q.vy + c * q.ty,
            num.rad * (0.65 + 0.35 * s),
            Math.min(1, (t - q.t0) / 0.05),
            s < 1 ? 1 - 0.45 * s : 0.5 + 0.04 * Math.sin(t * 14 + q.tx),
          );
        } else {
          // rising sparks
          const tau = t - tDisp;
          const u = tau / p.disp;
          if (u >= 1) continue;
          const f = (1 - Math.exp(-2.6 * tau)) / 2.6;
          dot(
            g,
            q.tx + q.dx * f,
            q.ty + q.dy * f - 14 * tau * tau,
            num.rad * (1 - 0.55 * u),
            Math.pow(1 - u, 1.3) * 0.85,
            0.5 + 0.25 * Math.sin(Math.PI * Math.min(1, u * 2)) - 0.35 * u,
          );
        }
      }
    },
  };
}
