import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildTextFragmentUrl, revealTextInPage, sameDocumentUrl } from '../src/shared/find-on-page';

describe('show on original page', () => {
  beforeAll(() => {
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    document.body.innerHTML = '';
    window.getSelection()?.removeAllRanges();
  });

  it('finds a sentence across inline elements, whitespace and quote variants', () => {
    document.body.innerHTML = `<article><p>Models   improve <a href="#">predictably</a> with
      compute. It’s a <em>robust</em> finding—mostly.</p></article>`;
    expect(revealTextInPage("It's a robust finding-mostly.")).toBe(true);
    expect(window.getSelection()?.toString()).toBe('It’s a robust finding—mostly.');
  });

  it('falls back to the longest clause when the full sentence differs', () => {
    document.body.innerHTML = `<p>Scaling holds across many regimes, as later work confirmed in detail.</p>`;
    expect(revealTextInPage('Scaling holds across many regimes (Kaplan, 2020), as later work confirmed in detail.')).toBe(true);
    expect(window.getSelection()?.toString()).toContain('as later work confirmed in detail');
  });

  it('ignores text inside the excluded overlay host and reports misses', () => {
    document.body.innerHTML = `<div id="host"><p>Only the overlay contains this sentence here.</p></div>`;
    expect(revealTextInPage('Only the overlay contains this sentence here.', 'host')).toBe(false);
  });

  it('builds a Chrome text-fragment URL with start,end for long passages', () => {
    const url = buildTextFragmentUrl(
      'https://ex.com/a#old',
      'Large language models improve predictably with compute across many well-known regimes.',
    );
    expect(url).toBe(
      'https://ex.com/a#:~:text=Large%20language%20models%20improve%20predictably,compute%20across%20many%20well%2Dknown%20regimes.',
    );
    expect(sameDocumentUrl('https://ex.com/a#x', 'https://ex.com/a')).toBe(true);
    expect(sameDocumentUrl('https://ex.com/a', 'https://ex.com/b')).toBe(false);
  });
});
