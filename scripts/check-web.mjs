#!/usr/bin/env node
// Checks the web build (run after `pnpm run build --target web`): `node scripts/check-web.mjs [dir]`.
// Fails (exit 1, one line per problem) when dist-web
//   - misses a file of the output contract (docs/web-build-plan.md),
//   - has JS touching chrome.runtime / chrome.storage (extension APIs must stay behind the platform seam),
//   - references a root-absolute URL ("/x") in HTML, CSS, JS loaders or the manifest: the site is
//     served from a subpath (/nova-reader/), so every URL must be relative,
//   - still ships v1 file names (reader.js, reader.css, settings.js) that the old worker cached,
//   - has an un-hashed ingest worker or fonts.css (stale across deploys), or the app does not name the
//     hashed worker / index.html does not link the hashed fonts.css,
//   - has a precache.json that is not an array of strings or lists files that do not exist.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const dir = resolve(process.argv[2] ?? 'dist-web');
const problems = [];
const fail = (msg) => problems.push(msg);

function walk(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(relative(dir, p).split(sep).join('/'));
  }
  return out;
}

if (!existsSync(dir) || !statSync(dir).isDirectory()) {
  console.error(`check-web: ${dir} does not exist; run \`pnpm run build --target web\` first`);
  process.exit(1);
}

const files = walk(dir);
const has = (f) => files.includes(f);

// 1. Output contract
for (const f of ['index.html', 'sw.js', 'manifest.json', 'reader.html', 'icon-192.png', 'icon-512.png',
  'precache.json']) {
  if (!has(f)) fail(`missing contract file: ${f}`);
}
const workerFile = files.find((f) => /^app\/ingest\.worker-[A-Za-z0-9]+\.js$/.test(f));
const fontsCssFile = files.find((f) => /^app\/fonts-[A-Za-z0-9]+\.css$/.test(f));
if (!workerFile) fail('missing contract file: app/ingest.worker-<hash>.js');
if (!fontsCssFile) fail('missing contract file: app/fonts-<hash>.css');
for (const f of ['app/ingest.worker.js', 'app/fonts.css']) {
  if (has(f)) fail(`un-hashed file would be served stale across deploys: ${f}`);
}
if (workerFile) {
  const name = workerFile.slice('app/'.length);
  const named = files.some((f) => /^app\/[^/]+\.js$/.test(f) && f !== workerFile && readFileSync(join(dir, f), 'utf8').includes(name));
  if (!named) fail(`no app script names the worker ${workerFile}`);
}
if (fontsCssFile && has('index.html') && !readFileSync(join(dir, 'index.html'), 'utf8').includes(fontsCssFile)) {
  fail(`index.html does not link ${fontsCssFile}`);
}
if (!files.some((f) => /^app\/[^/]+\.js$/.test(f))) fail('missing contract files: app/*.js');
if (!files.some((f) => /^app\/[^/]+\.css$/.test(f))) fail('missing contract files: app/*.css');
if (!files.some((f) => f.startsWith('app/fonts/'))) fail('missing contract files: app/fonts/*');

// 2. v1 names
for (const f of ['reader.js', 'reader.css', 'settings.js']) {
  if (has(f)) fail(`v1 file name still emitted (the old service worker cached it): ${f}`);
}

// 3. Extension API leaks
const CHROME_API = /\bchrome\s*\??\.\s*(runtime|storage)\b/;
for (const f of files.filter((f) => f.endsWith('.js'))) {
  const text = readFileSync(join(dir, f), 'utf8');
  const m = CHROME_API.exec(text);
  if (m) fail(`${f}: uses ${m[0].replace(/\s+/g, '')} (extension API in the web build)`);
}

// 4. Root-absolute URLs ("/x" but not "//host" or "./x")
const ABS = String.raw`\/(?![\/*])`;
const URL_PATTERNS = {
  html: [new RegExp(String.raw`\b(?:src|href|action|content|poster|srcset)\s*=\s*["']?` + ABS, 'gi')],
  css: [new RegExp(String.raw`url\(\s*["']?` + ABS, 'gi'), new RegExp(String.raw`@import\s+["']` + ABS, 'gi')],
  js: [new RegExp(String.raw`\b(?:fetch|import|importScripts|Worker|SharedWorker|register)\s*\(\s*["'\x60]` + ABS, 'g'),
    new RegExp(String.raw`new\s+URL\s*\(\s*["'\x60]` + ABS + String.raw`[^"'\x60]*["'\x60]\s*\)`, 'g')],
};
for (const f of files) {
  const ext = f.slice(f.lastIndexOf('.') + 1);
  const patterns = URL_PATTERNS[ext === 'mjs' ? 'js' : ext];
  if (!patterns) continue;
  const text = readFileSync(join(dir, f), 'utf8');
  for (const re of patterns) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (m) {
      const line = text.slice(0, m.index).split('\n').length;
      fail(`${f}:${line}: root-absolute URL breaks subpath hosting: ${text.slice(m.index, m.index + 60).split('\n')[0]}`);
    }
  }
}
if (has('manifest.json')) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    const urls = [manifest.start_url, manifest.scope, manifest.id, manifest.share_target?.action,
      ...(manifest.icons ?? []).map((i) => i.src)];
    for (const u of urls) {
      if (typeof u === 'string' && u.startsWith('/')) fail(`manifest.json: root-absolute URL ${u}`);
    }
    for (const icon of manifest.icons ?? []) {
      if (!has(String(icon.src).replace(/^\.\//, ''))) fail(`manifest.json: icon ${icon.src} does not exist`);
    }
  } catch (e) {
    fail(`manifest.json: ${e.message}`);
  }
}

// 5. precache.json
if (has('precache.json')) {
  let list;
  try {
    list = JSON.parse(readFileSync(join(dir, 'precache.json'), 'utf8'));
  } catch (e) {
    fail(`precache.json: ${e.message}`);
  }
  if (list !== undefined) {
    if (!Array.isArray(list) || list.some((f) => typeof f !== 'string')) {
      fail('precache.json: not an array of relative paths');
    } else {
      for (const f of list) {
        if (f.startsWith('/') || /^[a-z]+:/i.test(f)) fail(`precache.json: not a relative path: ${f}`);
        else if (!has(f.replace(/^\.\//, ''))) fail(`precache.json lists a missing file: ${f}`);
      }
      if (!list.some((f) => f.replace(/^\.\//, '') === 'index.html')) fail('precache.json: index.html not listed');
    }
  }
}

if (problems.length) {
  console.error(`check-web: ${problems.length} problem(s) in ${dir}`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-web: ok (${files.length} files in ${relative(process.cwd(), dir) || '.'})`);
