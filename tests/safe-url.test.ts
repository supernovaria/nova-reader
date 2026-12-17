import { describe, expect, it } from 'vitest';
import { safeImageUrl, safeLinkUrl } from '../src/shared/safe-url';
import { ingestHtml } from '../src/ingestion/html-ingestor';
import { ingestMarkdown } from '../src/ingestion/markdown-ingestor';
import { resolveUrl } from '../src/ingestion/dom-capture';

const BASE = 'https://example.com/articles/post';
// What the DOM hands us after entity decoding of `java&#9;script:`, `&#1;javascript:` and friends
const EVIL = [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'java\tscript:alert(1)',
  'java\nscript:alert(1)',
  '\u0001javascript:alert(1)',
  ' \u0000 javascript:alert(1)',
  'vbscript:msgbox(1)',
  'data:text/html,<script>alert(1)</script>',
  'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
  'file:///etc/passwd',
];

describe('safeLinkUrl / safeImageUrl', () => {
  it.each(EVIL)('rejects %j as a link and an image', (u) => {
    expect(safeLinkUrl(u, BASE)).toBeUndefined();
    expect(safeLinkUrl(u)).toBeUndefined();
    expect(safeImageUrl(u, BASE)).toBeUndefined();
    expect(resolveUrl(u, BASE)).toBe('');
  });

  it('allows http(s), mailto and same-document anchors, resolved against the base', () => {
    expect(safeLinkUrl('/x?y#z', BASE)).toBe('https://example.com/x?y#z');
    expect(safeLinkUrl('http://a.b/c')).toBe('http://a.b/c');
    expect(safeLinkUrl('mailto:a@b.c')).toBe('mailto:a@b.c');
    expect(safeLinkUrl('#S4.F6', BASE)).toBe('#S4.F6');
    expect(safeLinkUrl('relative/page')).toBe('relative/page');
    expect(safeLinkUrl('  ')).toBeUndefined();
    expect(safeLinkUrl('blob:https://a.b/1')).toBeUndefined();
  });

  it('allows http(s), blob and data:image sources', () => {
    expect(safeImageUrl('img/a.png', BASE)).toBe('https://example.com/articles/img/a.png');
    expect(safeImageUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(safeImageUrl('blob:https://a.b/1')).toBe('blob:https://a.b/1');
    expect(safeImageUrl('mailto:a@b.c')).toBeUndefined();
  });
});

function allUrls(res: unknown): string[] {
  const out: string[] = [];
  JSON.stringify(res, (k, v) => {
    if ((k === 'linkUrl' || k === 'src') && typeof v === 'string') out.push(v);
    return v;
  });
  return out;
}

describe('ingestion drops script-capable URLs', () => {
  it('HTML: entity-obfuscated javascript: and data:text/html links and images', () => {
    const html = `<!doctype html><html><head><title>T</title></head><body><article>
      <h1>Title</h1>
      <p>One <a href="java&#9;script:alert(1)">tab</a> two <a href="&#1;javascript:alert(1)">ctl</a>
      three <a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;">data</a>
      four <a href="/ok">fine link</a> and plenty of other words so the extractor keeps this paragraph.</p>
      <p>Another paragraph with enough words to look like an article body for the extractor to keep.</p>
      <figure><img src="java&#9;script:alert(1)" alt="x"><figcaption>Bad figure</figcaption></figure>
      <figure><img src="https://example.com/good.png" alt="y"><figcaption>Good figure</figcaption></figure>
    </article></body></html>`;
    const res = ingestHtml(html, { url: BASE });
    const urls = allUrls(res);
    // (jsdom's Defuddle fallback resolves against the test page, so match the path only)
    expect(urls.some((u) => /^https?:\/\/[^/]+\/ok$/.test(u))).toBe(true);
    expect(urls).toContain('https://example.com/good.png');
    for (const u of urls) {
      expect(u.replace(/[\s\u0000-\u001f]/g, '').toLowerCase()).not.toMatch(/^(javascript|data:text)/);
    }
  });

  it('Markdown: javascript: links and images are dropped, text kept', () => {
    const md = [
      '# T',
      '',
      'Click [here](javascript:alert(1)) or [there](java&#9;script:alert(1)) or [x](&#106;avascript:alert(1)) or [ok](https://a.b/c).',
      '',
      '![bad](javascript:alert(1))',
      '',
      '<img src="data:text/html,x" alt="bad2">',
      '',
      '![good](https://a.b/i.png)',
    ].join('\n');
    const res = ingestMarkdown(md);
    const urls = allUrls(res);
    expect(urls).toEqual(expect.arrayContaining(['https://a.b/c', 'https://a.b/i.png']));
    for (const u of urls) expect(u.toLowerCase()).not.toMatch(/script|data:text/);
    expect(JSON.stringify(res)).toContain('here');
  });
});
