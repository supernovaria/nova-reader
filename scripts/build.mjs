import esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distDir = resolve(rootDir, 'dist');
const webDistDir = resolve(rootDir, 'dist-web');
/** Builds are written here first and moved into dist/ or dist-web/ only when they succeed */
const stagingRoot = resolve(rootDir, '.build');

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

/** Options every esbuild call shares */
const base = {
  bundle: true,
  minify: true,
  platform: 'browser',
  jsx: 'automatic',
  jsxImportSource: 'preact',
  external: ['canvas'],
  logLevel: 'info',
};

function copyFonts(fontsDir) {
  mkdirSync(fontsDir, { recursive: true });
  const names = [];
  for (const [srcRel, destName] of FONT_FILES) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) throw new Error(`[build] Font file missing: ${srcRel}`);
    cpSync(srcPath, resolve(fontsDir, destName));
    names.push(destName);
  }
  return names;
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Windows: a file in the folder may be open for a moment (Explorer, an indexer, Chrome reloading it) */
function retrying(what, fn) {
  for (let attempt = 1; ; attempt++) {
    try {
      return fn();
    } catch (err) {
      if (attempt >= 8 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err?.code)) {
        throw new Error(`[build] ${what} failed: ${err?.message ?? err}`);
      }
      sleepMs(100 * attempt);
    }
  }
}

/** A fresh, empty staging folder for `name` (dist or dist-web) on the same drive as the target */
function stagingDir(name) {
  const dir = resolve(stagingRoot, name);
  retrying(`clearing ${dir}`, () => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Put a finished build in place: move the old folder aside (or delete it when it can't be
 * moved), rename the staged one in, then delete the old copy. A failed build never gets
 * here, so the folder Chrome loads the unpacked extension from keeps its last good files.
 */
function swapInto(staged, target) {
  const old = `${staged}.old`;
  retrying(`clearing ${old}`, () => rmSync(old, { recursive: true, force: true }));
  if (existsSync(target)) {
    try {
      retrying(`moving ${target} aside`, () => renameSync(target, old));
    } catch {
      retrying(`deleting ${target}`, () => rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    }
  }
  retrying(`moving the new build into ${target}`, () => renameSync(staged, target));
  try {
    rmSync(old, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    console.warn(`[build] warning: could not delete ${old} (deleted on the next build)`);
  }
}

async function staged(name, target, buildInto) {
  const dir = stagingDir(name);
  try {
    await buildInto(dir);
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  swapInto(dir, target);
  try {
    rmdirSync(stagingRoot); // only when empty
  } catch {
    /* another target still staged, or a leftover the next build clears */
  }
}

const STATIC_ASSETS = [
  ['src/ui/styles/fonts.css', 'fonts.css'],
  ['src/entrypoints/reader.html', 'reader.html'],
  ['src/entrypoints/sidepanel.html', 'sidepanel.html'],
  ['src/entrypoints/popup.html', 'popup.html'],
  ['src/entrypoints/options.html', 'options.html'],
];

async function buildExtension(outDir) {
  copyFonts(resolve(outDir, 'fonts'));

  for (const [srcRel, destName] of STATIC_ASSETS) {
    const srcPath = resolve(rootDir, srcRel);
    if (!existsSync(srcPath)) {
      throw new Error(`[build] Missing required static asset: ${srcRel}`);
    }
    cpSync(srcPath, resolve(outDir, destName));
  }

  // Build A: Content Script (IIFE, CSS inlined as strings for ShadowRoot)
  await esbuild.build({
    ...base,
    entryPoints: [resolve(rootDir, 'src/entrypoints/content.ts')],
    outfile: resolve(outDir, 'content.js'),
    format: 'iife',
    splitting: false,
    target: 'chrome128',
    loader: { '.css': 'text' },
    define,
  });

  // Build B: Extension Pages, Background Service Worker & Ingestion Worker (ESM + code splitting;
  // the ingest worker loads pdf.js as a chunk only for PDFs)
  await esbuild.build({
    ...base,
    entryPoints: [
      resolve(rootDir, 'src/entrypoints/background.ts'),
      resolve(rootDir, 'src/entrypoints/reader.tsx'),
      resolve(rootDir, 'src/entrypoints/sidepanel.tsx'),
      resolve(rootDir, 'src/entrypoints/popup.tsx'),
      resolve(rootDir, 'src/entrypoints/options.tsx'),
      resolve(rootDir, 'src/ingestion/ingest.worker.ts'),
    ],
    outdir: outDir,
    entryNames: '[name]',
    format: 'esm',
    splitting: true,
    target: 'chrome128',
    loader: { '.css': 'css' },
    define,
  });
}

// ---- Web build (dist-web/; layout = the output contract in docs/web-build-plan.md) ----

/** Copied from src/web/pwa/ (phase 2b); skipped with a warning while missing */
const PWA_FILES = ['sw.js', 'manifest.json', 'reader.html', 'icon-192.png', 'icon-512.png'];

const toPosix = (p) => p.split(sep).join('/');

async function buildWeb(outDir) {
  const appDir = resolve(outDir, 'app');
  const emitted = new Set();

  for (const name of copyFonts(resolve(appDir, 'fonts'))) emitted.add(`app/fonts/${name}`);
  // fonts.css refers to ./fonts/<file>: relative to app/ that is app/fonts/. Content-hashed name, so a
  // deploy never serves last deploy's copy from the HTTP cache (Pages: max-age=600) or the SW cache.
  const fontsCss = readFileSync(resolve(rootDir, 'src/ui/styles/fonts.css'));
  const fontsCssRel = `app/fonts-${createHash('sha256').update(fontsCss).digest('hex').slice(0, 8).toUpperCase()}.css`;
  writeFileSync(resolve(outDir, fontsCssRel), fontsCss);
  emitted.add(fontsCssRel);

  for (const name of PWA_FILES) {
    const srcPath = resolve(rootDir, 'src/web/pwa', name);
    if (!existsSync(srcPath)) {
      console.warn(`[build] warning: src/web/pwa/${name} is missing; dist-web/${name} skipped`);
      continue;
    }
    cpSync(srcPath, resolve(outDir, name));
    emitted.add(name);
  }

  const common = {
    ...base,
    target: 'es2020',
    // `chrome` is not there on the web: guarded extension branches fold away
    define: { ...define, chrome: 'undefined', 'globalThis.chrome': 'undefined' },
    metafile: true,
  };

  // The ingest worker: a hashed entry (its path reaches the app through a define) and its own
  // chunks, pdf.js among them, loaded with import() only for PDFs. Every chunk is precached.
  const worker = await esbuild.build({
    ...common,
    entryPoints: { 'ingest.worker': resolve(rootDir, 'src/ingestion/ingest.worker.ts') },
    outdir: appDir,
    entryNames: '[name]-[hash]',
    chunkNames: 'worker-chunk-[hash]',
    format: 'esm',
    splitting: true,
  });
  const workerJs = Object.keys(worker.metafile.outputs)
    .map((out) => toPosix(relative(outDir, resolve(rootDir, out))))
    .find((rel) => /^app\/ingest\.worker-[^/]+\.js$/.test(rel));
  if (!workerJs) throw new Error('[build] ingest worker missing from the metafile');

  // The app: hashed entry + chunks (the reader, the extractors, EPUB and the panels load lazily)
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
      const rel = toPosix(relative(outDir, resolve(rootDir, out)));
      if (rel.endsWith('.map')) continue;
      emitted.add(rel);
      if (info.entryPoint && toPosix(info.entryPoint).endsWith('src/entrypoints/web.tsx')) {
        entryJs = rel;
        if (info.cssBundle) entryCss = toPosix(relative(outDir, resolve(rootDir, info.cssBundle)));
      }
    }
  }
  if (!entryJs) throw new Error('[build] web entry missing from the metafile');

  // The reader's and the extractors' chunks with everything they import, flattened, minus what the
  // entry already loads: the app preloads them all at once when a document is opening, so a `#doc=`
  // or `?url=` cold start does not discover them one import level (one round trip) at a time.
  const outputs = app.metafile.outputs;
  const closure = (out, into = new Set()) => {
    if (into.has(out)) return into;
    into.add(out);
    for (const i of outputs[out]?.imports ?? []) if (i.kind === 'import-statement') closure(i.path, into);
    return into;
  };
  const outOf = (srcSuffix) => Object.keys(outputs).find((o) => o.endsWith('.js') && outputs[o].entryPoint && toPosix(outputs[o].entryPoint).endsWith(srcSuffix));
  const eager = closure(outOf('src/entrypoints/web.tsx'));
  const preload = new Set();
  for (const lazy of ['src/web/app/ReaderView.tsx', 'src/web/app/open-input.ts']) {
    const out = outOf(lazy);
    if (!out) throw new Error(`[build] lazy chunk for ${lazy} missing from the metafile`);
    for (const f of closure(out)) if (!eager.has(f)) preload.add(`./${toPosix(relative(outDir, resolve(rootDir, f)))}`);
  }

  const template = readFileSync(resolve(rootDir, 'src/entrypoints/web.html'), 'utf8');
  const html = template
    .replace('<!-- nova:fonts -->', `<link rel="stylesheet" href="./${fontsCssRel}" />`)
    .replace('<!-- nova:css -->', entryCss ? `<link rel="stylesheet" href="./${entryCss}" />` : '')
    .replace('<!-- nova:js -->', `<script type="module" src="./${entryJs}"></script>`)
    .replace('<!-- nova:preload -->', `<meta name="nova-preload" content="${[...preload].sort().join(' ')}" />`);
  writeFileSync(resolve(outDir, 'index.html'), html);
  emitted.add('index.html');

  // Every emitted file (the ingest worker and all lazy chunks included, so PDFs and the reader
  // work offline) except the service worker itself and this list
  const precache = [...emitted].filter((f) => f !== 'sw.js' && f !== 'precache.json').sort();
  for (const f of precache) {
    if (!existsSync(resolve(outDir, f))) throw new Error(`[build] precache lists a missing file: ${f}`);
  }
  writeFileSync(resolve(outDir, 'precache.json'), `${JSON.stringify(precache, null, 1)}\n`);
  console.log(`[build] dist-web: ${precache.length} files precached (entry ${entryJs}, worker ${workerJs})`);
}

async function build() {
  const target = parseTarget(process.argv.slice(2));
  if (target === 'ext' || target === 'all') await staged('dist', distDir, buildExtension);
  if (target === 'web' || target === 'all') await staged('dist-web', webDistDir, buildWeb);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
