import esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const fontsDistDir = resolve(distDir, 'fonts');
const webDistDir = resolve(rootDir, 'dist-web');

// `--target ext` (default: dist/, the unpacked extension) | `web` (dist-web/, the PWA) | `all`
function parseTarget(argv) {
  const eq = argv.find((a) => a.startsWith('--target='));
  const i = argv.indexOf('--target');
  const value = eq ? eq.slice('--target='.length) : i >= 0 ? argv[i + 1] : 'ext';
  if (!['ext', 'web', 'all'].includes(value)) {
    throw new Error(`[build] Unknown --target "${value}" (use ext, web or all)`);
  }
  return value;
}

// One list of bundled font faces, shared with src/shared/font-faces.ts and fonts.css
const FONT_FILES = JSON.parse(readFileSync(resolve(rootDir, 'src/shared/font-list.json'), 'utf8')).map((face) => {
  const name = `${face.package}-latin-${face.weight}-${face.style}.woff2`;
  return [`node_modules/@fontsource/${face.package}/files/${name}`, name];
});

// One version for every build (package.json and manifest.json are bumped together)
const PKG_VERSION = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')).version;
// NOVA_PROXY_URL: the web reader's own CORS proxy (proxy/, a Cloudflare Worker); empty = public proxies only
const define = {
  __NOVA_VERSION__: JSON.stringify(PKG_VERSION),
  __NOVA_PROXY_URL__: JSON.stringify(process.env.NOVA_PROXY_URL ?? ''),
  // NOVA_WEB_URL: the web reader "Continue on phone" links open (src/shared/continue-link.ts)
  __NOVA_WEB_URL__: JSON.stringify(process.env.NOVA_WEB_URL || 'https://reader.nova-projects.cc/'),
};

const STATIC_ASSETS = [
  ['src/ui/styles/fonts.css', 'fonts.css'],
  ['src/entrypoints/reader.html', 'reader.html'],
  ['src/entrypoints/sidepanel.html', 'sidepanel.html'],
  ['src/entrypoints/popup.html', 'popup.html'],
  ['src/entrypoints/options.html', 'options.html'],
];

async function buildExtension() {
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

// ---- Web build (dist-web/; layout = the output contract in docs/web-build-plan.md) ----

/** Copied from src/web/pwa/ (phase 2b); skipped with a warning while missing */
const PWA_FILES = ['sw.js', 'manifest.json', 'reader.html', 'icon-192.png', 'icon-512.png'];

const toPosix = (p) => p.split(sep).join('/');

async function buildWeb() {
  rmSync(webDistDir, { recursive: true, force: true });
  const appDir = resolve(webDistDir, 'app');
  const webFontsDir = resolve(appDir, 'fonts');
  mkdirSync(webFontsDir, { recursive: true });
  const emitted = new Set();

  for (const [srcRel, destName] of FONT_FILES) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) throw new Error(`[build] Font file missing: ${srcRel}`);
    cpSync(srcPath, resolve(webFontsDir, destName));
    emitted.add(`app/fonts/${destName}`);
  }
  // fonts.css refers to ./fonts/<file>: relative to app/ that is app/fonts/. Content-hashed name, so a
  // deploy never serves last deploy's copy from the HTTP cache (Pages: max-age=600) or the SW cache.
  const fontsCss = readFileSync(resolve(rootDir, 'src/ui/styles/fonts.css'));
  const fontsCssRel = `app/fonts-${createHash('sha256').update(fontsCss).digest('hex').slice(0, 8).toUpperCase()}.css`;
  writeFileSync(resolve(webDistDir, fontsCssRel), fontsCss);
  emitted.add(fontsCssRel);

  for (const name of PWA_FILES) {
    const srcPath = resolve(rootDir, 'src/web/pwa', name);
    if (!existsSync(srcPath)) {
      console.warn(`[build] warning: src/web/pwa/${name} is missing; dist-web/${name} skipped`);
      continue;
    }
    cpSync(srcPath, resolve(webDistDir, name));
    emitted.add(name);
  }

  const common = {
    bundle: true,
    minify: true,
    target: 'es2020',
    platform: 'browser',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    external: ['canvas'],
    // `chrome` is not there on the web: guarded extension branches fold away
    define: { ...define, chrome: 'undefined', 'globalThis.chrome': 'undefined' },
    metafile: true,
    logLevel: 'info',
  };

  // The ingest worker: one hashed file; its path reaches the app through a define
  const worker = await esbuild.build({
    ...common,
    entryPoints: { 'ingest.worker': resolve(rootDir, 'src/ingestion/ingest.worker.ts') },
    outdir: appDir,
    entryNames: '[name]-[hash]',
    format: 'esm',
    splitting: false,
  });
  const workerJs = Object.keys(worker.metafile.outputs)
    .map((out) => toPosix(relative(webDistDir, resolve(rootDir, out))))
    .find((rel) => /^app\/ingest\.worker-[^/]+\.js$/.test(rel));
  if (!workerJs) throw new Error('[build] ingest worker missing from the metafile');

  // The app: hashed entry + chunks (pdf.js, EPUB and the rest load lazily)
  const app = await esbuild.build({
    ...common,
    define: { ...common.define, __NOVA_WEB_WORKER__: JSON.stringify(workerJs) },
    entryPoints: { web: resolve(rootDir, 'src/entrypoints/web.tsx') },
    outdir: appDir,
    entryNames: '[name]-[hash]',
    chunkNames: 'chunk-[hash]',
    assetNames: 'asset-[hash]',
    format: 'esm',
    splitting: true,
    loader: { '.css': 'css' },
  });

  let entryJs = null;
  let entryCss = null;
  for (const meta of [app.metafile, worker.metafile]) {
    for (const [out, info] of Object.entries(meta.outputs)) {
      const rel = toPosix(relative(webDistDir, resolve(rootDir, out)));
      if (rel.endsWith('.map')) continue;
      emitted.add(rel);
      if (info.entryPoint && toPosix(info.entryPoint).endsWith('src/entrypoints/web.tsx')) {
        entryJs = rel;
        if (info.cssBundle) entryCss = toPosix(relative(webDistDir, resolve(rootDir, info.cssBundle)));
      }
    }
  }
  if (!entryJs) throw new Error('[build] web entry missing from the metafile');

  const template = readFileSync(resolve(rootDir, 'src/entrypoints/web.html'), 'utf8');
  const html = template
    .replace('<!-- nova:fonts -->', `<link rel="stylesheet" href="./${fontsCssRel}" />`)
    .replace('<!-- nova:css -->', entryCss ? `<link rel="stylesheet" href="./${entryCss}" />` : '')
    .replace('<!-- nova:js -->', `<script type="module" src="./${entryJs}"></script>`);
  writeFileSync(resolve(webDistDir, 'index.html'), html);
  emitted.add('index.html');

  // Every emitted file but the worker and this list itself (sw.js skips both anyway)
  const precache = [...emitted].filter((f) => f !== 'sw.js' && f !== 'precache.json').sort();
  for (const f of precache) {
    if (!existsSync(resolve(webDistDir, f))) throw new Error(`[build] precache lists a missing file: ${f}`);
  }
  writeFileSync(resolve(webDistDir, 'precache.json'), `${JSON.stringify(precache, null, 1)}\n`);
  console.log(`[build] dist-web: ${precache.length} files precached (entry ${entryJs}, worker ${workerJs})`);
}

async function build() {
  const target = parseTarget(process.argv.slice(2));
  if (target === 'ext' || target === 'all') await buildExtension();
  if (target === 'web' || target === 'all') await buildWeb();
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
