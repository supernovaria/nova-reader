/**
 * "Show on page" on the web: open the original in a new tab, scrolled to the passage
 * with a text fragment (`#:~:text=`). Long passages use the start,end form.
 */

const enc = (s: string) => encodeURIComponent(s).replace(/-/g, '%2D').replace(/,/g, '%2C');

export function textFragmentUrl(url: string, text: string): string {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length === 0) return url;
  const base = url.replace(/#.*$/, '');
  const frag =
    words.length <= 8 ? enc(words.join(' ')) : `${enc(words.slice(0, 4).join(' '))},${enc(words.slice(-4).join(' '))}`;
  return `${base}#:~:text=${frag}`;
}
