import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFontFacesCss, FONT_FACES, fontFileName } from '../src/shared/font-faces';
import { FONT_STACK_MAP } from '../src/shared/settings';

const root = resolve(process.cwd());
const read = (rel: string) => readFileSync(resolve(root, rel), 'utf8').replace(/\r\n/g, '\n');

describe('bundled fonts', () => {
  it('the build copies exactly the files the font faces name', () => {
    const build = read('scripts/build.mjs');
    // The build derives its list from the same JSON the faces come from
    expect(build).toContain("src/shared/font-list.json");
    expect(build).toContain('${face.package}-latin-${face.weight}-${face.style}.woff2');
    const names = FONT_FACES.map(fontFileName);
    expect(new Set(names).size).toBe(names.length);
    const css = buildFontFacesCss('chrome-extension://id/dist/fonts/');
    const urls = [...css.matchAll(/url\('chrome-extension:\/\/id\/dist\/fonts\/([^']+)'\)/g)].map((m) => m[1]);
    expect(urls).toEqual(names);
  });

  it('every font file exists in its package, which is under the SIL Open Font License', () => {
    for (const face of FONT_FACES) {
      const dir = resolve(root, 'node_modules/@fontsource', face.package);
      expect(existsSync(resolve(dir, 'files', fontFileName(face))), fontFileName(face)).toBe(true);
      expect(readFileSync(resolve(dir, 'LICENSE'), 'utf8')).toMatch(/SIL Open Font License, Version 1\.1/);
      expect(JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).license).toBe('OFL-1.1');
    }
  });

  it('fonts.css (extension pages) declares the same faces as the overlay injects', () => {
    expect(read('src/ui/styles/fonts.css').trim()).toBe(buildFontFacesCss('./fonts').trim());
  });

  it('every font a setting can pick is bundled, with regular, italic, semibold and bold where text needs them', () => {
    const families = new Set(FONT_FACES.map((f) => f.family));
    for (const [id, stack] of Object.entries(FONT_STACK_MAP)) {
      const first = /^'([^']+)'/.exec(stack)?.[1];
      if (id === 'system') {
        expect(first).toBeUndefined();
        continue;
      }
      expect(families.has(first ?? ''), id).toBe(true);
    }
    const has = (family: string, weight: number, style: string) =>
      FONT_FACES.some((f) => f.family === family && f.weight === weight && f.style === style);
    for (const [w, s] of [[400, 'normal'], [400, 'italic'], [600, 'normal'], [700, 'normal'], [700, 'italic']] as const) {
      expect(has('Atkinson Hyperlegible Next', w, s), `${w} ${s}`).toBe(true);
    }
    for (const family of ['Source Serif 4', 'Inter', 'Literata']) {
      expect(has(family, 400, 'normal') && has(family, 400, 'italic') && has(family, 700, 'normal'), family).toBe(true);
    }
    expect(families.has('Atkinson Hyperlegible')).toBe(false);
  });
});
