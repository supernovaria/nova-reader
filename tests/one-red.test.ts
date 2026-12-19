// One red: every red in the stylesheets is the logo red (--nova-red) or its wash (--nova-red-wash),
// both defined only in tokens.css. Per-theme reds and colour-mixes of the red made the UI show
// four different reds.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = resolve(process.cwd(), 'src');
const cssFiles = (): string[] =>
  readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith('.css'))
    .map((f) => resolve(src, f));

function isRed(r: number, g: number, b: number): boolean {
  const mx = Math.max(r, g, b) / 255;
  const mn = Math.min(r, g, b) / 255;
  if (mx === mn) return false;
  const d = mx - mn;
  const l = (mx + mn) / 2;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = r / 255 === mx ? ((g - b) / 255 / d + 6) % 6 : g / 255 === mx ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4;
  h *= 60;
  return (h < 20 || h > 335) && s > 0.4 && l > 0.2 && l < 0.92;
}

function redLiterals(css: string): string[] {
  const found: string[] = [];
  for (const m of css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)[^)]*\)/gi)) {
    let rgb: number[];
    if (m[1]) {
      const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
      rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    } else {
      rgb = [Number(m[2]), Number(m[3]), Number(m[4])];
    }
    if (isRed(rgb[0], rgb[1], rgb[2])) found.push(m[0]);
  }
  return found;
}

describe('one red', () => {
  const files = cssFiles();

  it('has no red literal outside tokens.css', () => {
    expect(files.length).toBeGreaterThan(8);
    const offenders = files
      .filter((f) => !f.endsWith('tokens.css'))
      .flatMap((f) => redLiterals(readFileSync(f, 'utf8')).map((c) => `${f}: ${c}`));
    expect(offenders).toEqual([]);
  });

  it('tokens.css uses only the logo red and its wash', () => {
    const tokens = readFileSync(resolve(src, 'ui/styles/tokens.css'), 'utf8');
    const reds = new Set(redLiterals(tokens).map((c) => c.toLowerCase().replace(/rgba\((\d+), (\d+), (\d+),.*/, 'rgba($1, $2, $3)')));
    expect([...reds].sort()).toEqual(['#e63946', 'rgba(230, 57, 70)']);
  });

  it('never mixes the red into another shade', () => {
    const mixes = files.flatMap((f) =>
      [...readFileSync(f, 'utf8').matchAll(/color-mix\([^;]*var\(--nova-(orp|red)\)[^;]*/g)].map((m) => `${f}: ${m[0]}`),
    );
    expect(mixes).toEqual([]);
  });
});
