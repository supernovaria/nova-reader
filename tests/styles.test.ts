import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

/** Shared stylesheets a page imports, in import order */
function pageStyles(rel: string): string[] {
  return [...read(rel).matchAll(/^import '\.\.\/ui\/styles\/([\w-]+)\.css';$/gm)].map((m) => m[1]);
}

const READER_STYLES = ['tokens', 'stages', 'rsvp', 'shell', 'cards', 'search', 'settings', 'feedback'];

describe('stylesheet wiring', () => {
  it('the reader tab and the side panel load the same files in the same order', () => {
    expect(pageStyles('src/entrypoints/reader.tsx')).toEqual(READER_STYLES);
    expect(pageStyles('src/entrypoints/sidepanel.tsx')).toEqual(READER_STYLES);
  });

  it('the in-page overlay gets exactly the reader page CSS, in the same order', () => {
    const content = read('src/entrypoints/content.ts');
    const names = new Map(
      [...content.matchAll(/^import (\w+) from '\.\.\/ui\/styles\/([\w-]+)\.css';$/gm)].map((m) => [m[1], m[2]]),
    );
    const joined = /styleEl\.textContent = \[([^\]]+)\]\.join\('\\n'\)/.exec(content);
    expect(joined).not.toBeNull();
    const order = joined![1].split(',').map((v) => names.get(v.trim()));
    expect(order).toEqual(READER_STYLES);
    // Nothing imported and then left out
    expect([...names.values()].sort()).toEqual([...READER_STYLES].sort());
  });

  it('the popup loads the shared UI files (it has no reading stage)', () => {
    expect(pageStyles('src/entrypoints/popup.tsx')).toEqual(['tokens', 'shell', 'cards', 'search', 'settings', 'feedback']);
  });

  it('RSVP and Split rules live in rsvp.css only', () => {
    const rsvpOwned = /\.nova-(rsvp|split|word-grid|word-before|word-after|word-orp|focal)/;
    const selectors = (css: string) =>
      css
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((l) => /^[.:a-z@\[]/i.test(l) && !l.startsWith('@'));
    const stage = selectors(read('src/ui/styles/stages.css'));
    const rsvp = selectors(read('src/ui/styles/rsvp.css'));
    expect(stage.filter((l) => rsvpOwned.test(l))).toEqual([]);
    expect(rsvp.length).toBeGreaterThan(20);
    expect(rsvp.filter((l) => /\.nova-(prose|preview|media|jump|cite|line-)/.test(l))).toEqual([]);
  });

  it('the v3 tokens exist', () => {
    const tokens = read('src/ui/styles/tokens.css');
    for (const name of [
      'radius-xs', 'radius-pill', 'text-2xs', 'text-xl', 'weight-semibold', 'space-1', 'space-8', 'dur-fast',
      'dur-flash', 'ease-out', 'ease-in-out', 'shadow-1', 'shadow-3', 'z-overlay', 'z-toast', 'font-rsvp',
      'letter-spacing', 'word-spacing', 'calm-opacity', 'line-bar-w',
    ]) {
      expect(tokens, name).toMatch(new RegExp(`--nova-${name}:`));
    }
  });
});
