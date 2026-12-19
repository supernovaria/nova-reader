// @vitest-environment node
/**
 * What loads eagerly (R5, R6, R17): bundles the entry points the way scripts/build.mjs does
 * and walks the static import graph, so a new static import of a heavy module fails here.
 */
import esbuild from 'esbuild';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

async function staticInputs(entry: string): Promise<string[]> {
  const result = await esbuild.build({
    entryPoints: [resolve(process.cwd(), entry)],
    bundle: true,
    write: false,
    outdir: 'out',
    format: 'esm',
    splitting: true,
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    external: ['canvas'],
    loader: { '.css': 'empty' },
    metafile: true,
    logLevel: 'silent',
  });
  const { inputs } = result.metafile;
  const start = Object.keys(inputs).find((k) => resolve(process.cwd(), k) === resolve(process.cwd(), entry));
  expect(start).toBeDefined();
  const seen = new Set<string>();
  const stack = [start!];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const i of inputs[f]?.imports ?? []) if (i.kind === 'import-statement') stack.push(i.path);
  }
  return [...seen];
}

const has = (files: string[], part: string) => files.some((f) => f.replace(/\\/g, '/').includes(part));

describe('eager bundles', () => {
  it('the web start screen loads neither the reader nor the extractors', async () => {
    const files = await staticInputs('src/entrypoints/web.tsx');
    expect(has(files, 'src/web/app/StartScreen.tsx')).toBe(true);
    for (const lazy of ['defuddle', '@mozilla/readability', 'src/ingestion/html-ingestor', 'src/ui/ReaderApp', 'src/engine/reader-engine', 'src/web/app/open-input', 'src/ui/settings/SettingsView']) {
      expect(has(files, lazy), lazy).toBe(false);
    }
  });

  it('the ingest worker loads pdf.js only for PDFs', async () => {
    const files = await staticInputs('src/ingestion/ingest.worker.ts');
    expect(has(files, 'src/ingestion/assemble')).toBe(true);
    expect(has(files, 'pdfjs-dist')).toBe(false);
    expect(has(files, 'src/ingestion/pdf-ingestor')).toBe(false);
  });

  it.each(['popup', 'sidepanel', 'reader'])('the extension %s page loads the extractors only on use', async (page) => {
    const files = await staticInputs(`src/entrypoints/${page}.tsx`);
    expect(has(files, 'defuddle')).toBe(false);
    expect(has(files, 'src/ingestion/client-ingest')).toBe(false);
  });

  it('the popup loads "Continue on phone" (QR, link, card) only after it has painted', async () => {
    const files = await staticInputs('src/entrypoints/popup.tsx');
    expect(has(files, 'src/entrypoints/popup-continue-pick')).toBe(true);
    for (const lazy of ['uqr', 'src/entrypoints/popup-continue.tsx', 'src/shared/continue-link', 'src/ui/ContinueCard']) {
      expect(has(files, lazy), lazy).toBe(false);
    }
  });
});

describe('web lazy loaders', () => {
  it('share one request, and retry after a failure', async () => {
    vi.resetModules();
    const lazy = await import('../src/web/app/lazy');
    expect(lazy.loadOpenInput.loaded()).toBeNull();
    const [a, b] = await Promise.all([lazy.loadOpenInput(), lazy.loadOpenInput()]);
    expect(a).toBe(b);
    expect(lazy.loadOpenInput.loaded()).toBe(a);
    expect(typeof a.openInput).toBe('function');
  });

  it('a failed load (offline, chunk not cached) can be tried again', async () => {
    const { once } = await import('../src/web/app/lazy');
    let calls = 0;
    const load = once(async () => {
      calls += 1;
      if (calls === 1) throw new Error('offline');
      return 'mod';
    });
    await expect(load()).rejects.toThrow('offline');
    expect(load.loaded()).toBeNull();
    expect(await load()).toBe('mod');
    expect(await load()).toBe('mod');
    expect(calls).toBe(2);
  });
});
