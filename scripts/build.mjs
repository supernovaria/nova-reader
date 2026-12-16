import esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const fontsDistDir = resolve(distDir, 'fonts');

// One list of bundled font faces, shared with src/shared/font-faces.ts and fonts.css
const FONT_FILES = JSON.parse(readFileSync(resolve(rootDir, 'src/shared/font-list.json'), 'utf8')).map((face) => {
  const name = `${face.package}-latin-${face.weight}-${face.style}.woff2`;
  return [`node_modules/@fontsource/${face.package}/files/${name}`, name];
});

// One version for every build (package.json and manifest.json are bumped together)
const PKG_VERSION = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')).version;
const define = { __NOVA_VERSION__: JSON.stringify(PKG_VERSION) };

const STATIC_ASSETS = [
  ['src/ui/styles/fonts.css', 'fonts.css'],
  ['src/entrypoints/reader.html', 'reader.html'],
  ['src/entrypoints/sidepanel.html', 'sidepanel.html'],
  ['src/entrypoints/popup.html', 'popup.html'],
  ['src/entrypoints/options.html', 'options.html'],
];

async function build() {
  rmSync(distDir, { recursive: true, force: true });
  mkdirSync(fontsDistDir, { recursive: true });

  for (const [srcRel, destName] of FONT_FILES) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) {
      throw new Error(`[build] Font file missing: ${srcRel}`);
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
    define,
    logLevel: 'info',
  });

  // Build B: Extension Pages, Background Service Worker & Ingestion Worker (ESM + code splitting)
  await esbuild.build({
    entryPoints: [
      resolve(rootDir, 'src/entrypoints/background.ts'),
      resolve(rootDir, 'src/entrypoints/reader.tsx'),
      resolve(rootDir, 'src/entrypoints/sidepanel.tsx'),
      resolve(rootDir, 'src/entrypoints/popup.tsx'),
      resolve(rootDir, 'src/entrypoints/options.tsx'),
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
    define,
    logLevel: 'info',
  });
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
