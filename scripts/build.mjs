import esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const fontsDistDir = resolve(distDir, 'fonts');

const FONT_FILES = [
  [
    'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2',
    'atkinson-hyperlegible-latin-400-normal.woff2',
  ],
  [
    'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-italic.woff2',
    'atkinson-hyperlegible-latin-400-italic.woff2',
  ],
  [
    'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2',
    'atkinson-hyperlegible-latin-700-normal.woff2',
  ],
  [
    'node_modules/@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-italic.woff2',
    'atkinson-hyperlegible-latin-700-italic.woff2',
  ],
  [
    'node_modules/@fontsource/literata/files/literata-latin-400-normal.woff2',
    'literata-latin-400-normal.woff2',
  ],
  [
    'node_modules/@fontsource/literata/files/literata-latin-400-italic.woff2',
    'literata-latin-400-italic.woff2',
  ],
  [
    'node_modules/@fontsource/literata/files/literata-latin-600-normal.woff2',
    'literata-latin-600-normal.woff2',
  ],
  [
    'node_modules/@fontsource/literata/files/literata-latin-700-normal.woff2',
    'literata-latin-700-normal.woff2',
  ],
  [
    'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2',
    'jetbrains-mono-latin-400-normal.woff2',
  ],
  [
    'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2',
    'jetbrains-mono-latin-600-normal.woff2',
  ],
];

const STATIC_ASSETS = [
  ['src/ui/styles/fonts.css', 'fonts.css'],
  ['src/entrypoints/reader.html', 'reader.html'],
  ['src/entrypoints/sidepanel.html', 'sidepanel.html'],
  ['src/entrypoints/popup.html', 'popup.html'],
];

async function build() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(fontsDistDir, { recursive: true });

  for (const [srcRel, destName] of FONT_FILES) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) {
      console.warn(`[build] Warning: font file missing: ${srcRel}`);
      continue;
    }
    cpSync(srcPath, resolve(fontsDistDir, destName));
  }

  for (const [srcRel, destName] of STATIC_ASSETS) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) {
      throw new Error(`[build] Missing required static asset: ${srcRel}`);
    }
    cpSync(srcPath, resolve(distDir, destName));
  }

  // Build A: Content Script (IIFE, CSS inlined as strings for ShadowRoot)
  await esbuild.build({
    entryPoints: [resolve(rootDir, 'src/entrypoints/content.ts')],
    outfile: resolve(distDir, 'content.js'),
    format: 'iife',
    bundle: true,
    minify: true,
    splitting: false,
    target: 'chrome128',
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.css': 'text' },
    external: ['canvas'],
    logLevel: 'info',
  });

  // Build B: Extension Pages, Background Service Worker & Ingestion Worker (ESM + code splitting)
  await esbuild.build({
    entryPoints: [
      resolve(rootDir, 'src/entrypoints/background.ts'),
      resolve(rootDir, 'src/entrypoints/reader.tsx'),
      resolve(rootDir, 'src/entrypoints/sidepanel.tsx'),
      resolve(rootDir, 'src/entrypoints/popup.tsx'),
      resolve(rootDir, 'src/ingestion/ingest.worker.ts'),
    ],
    outdir: distDir,
    entryNames: '[name]',
    format: 'esm',
    bundle: true,
    minify: true,
    splitting: true,
    target: 'chrome128',
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    loader: { '.css': 'css' },
    external: ['canvas'],
    logLevel: 'info',
  });
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
