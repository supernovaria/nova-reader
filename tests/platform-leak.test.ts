/**
 * Shared code reaches chrome.runtime / chrome.storage only through src/platform, so the
 * web build cannot touch them. Property accesses are found with the TypeScript parser:
 * comments and type positions (`chrome.storage.StorageChange`) are not accesses.
 */
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/** Files allowed to use chrome.runtime / chrome.storage directly */
const ALLOWED = new Set([
  'src/platform/chrome.ts',
  // Chrome branch: the content script's NOVA_DB_RPC to the background
  'src/storage/storage-client.ts',
  // Extension-only entry points (not built for the web)
  'src/entrypoints/background.ts',
  'src/entrypoints/content.ts',
  'src/entrypoints/popup.tsx',
  'src/entrypoints/sidepanel.tsx',
  'src/entrypoints/options.tsx',
  'src/entrypoints/context-menu.ts',
  'src/entrypoints/menu-locate.ts',
  'src/entrypoints/reader.tsx',
  // Show-on-page fallback, only used when no onShowOnPage handler is passed (the web passes one)
  'src/ui/ReaderApp.tsx',
]);

const API_NAMES = new Set(['runtime', 'storage']);

function isChromeRoot(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === 'chrome';
  // globalThis.chrome / window.chrome
  return ts.isPropertyAccessExpression(expr) && expr.name.text === 'chrome';
}

/** `chrome.runtime` / `chrome.storage` (also `?.`) accesses in a source file, as line numbers */
export function chromeAccesses(fileName: string, text: string): number[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lines: number[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && API_NAMES.has(node.name.text) && isChromeRoot(node.expression)) {
      lines.push(sf.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    } else if (
      ts.isElementAccessExpression(node) &&
      isChromeRoot(node.expression) &&
      ts.isStringLiteral(node.argumentExpression) &&
      API_NAMES.has(node.argumentExpression.text)
    ) {
      lines.push(sf.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return lines;
}

describe('platform leak check', () => {
  it('finds accesses but not comments, strings or types', () => {
    const src = [
      '// chrome.runtime.sendMessage(x)',
      "const s = 'chrome.storage.local';",
      'let c: chrome.storage.StorageChange | undefined;',
      'function f(a: typeof chrome.runtime) {}',
      'chrome.runtime.sendMessage({});',
      'void chrome?.storage?.local;',
      'globalThis.chrome.runtime;',
    ].join('\n');
    expect(chromeAccesses('x.ts', src)).toEqual([5, 6, 7]);
  });

  it('no chrome.runtime / chrome.storage outside src/platform/chrome.ts and extension-only files', () => {
    const offenders: string[] = [];
    let scanned = 0;
    let allowedWithAccess = 0;
    for (const rel of readdirSync('src', { recursive: true })) {
      const path = `src/${rel.replace(/\\/g, '/')}`;
      if (!/\.tsx?$/.test(path) || path.endsWith('.d.ts')) continue;
      scanned++;
      if (ALLOWED.has(path)) {
        if (chromeAccesses(path, readFileSync(path, 'utf8')).length) allowedWithAccess++;
        continue;
      }
      for (const line of chromeAccesses(path, readFileSync(path, 'utf8'))) offenders.push(`${path}:${line}`);
    }
    expect(offenders).toEqual([]);
    // The walk really saw the sources, and the allowed files really use chrome
    expect(scanned).toBeGreaterThan(50);
    expect(allowedWithAccess).toBeGreaterThanOrEqual(5);
  });
});
