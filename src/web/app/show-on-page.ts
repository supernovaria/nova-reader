/**
 * "Show on page" on the web: open the original in this tab, scrolled to the passage
 * with a text fragment (`#:~:text=`; long passages use the start,end form). Same tab, so
 * the phone's Back gesture returns to the reader, which reopens the document (`#doc=`)
 * at the saved place.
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

/** How long leaving waits for the session save before it goes anyway */
export const LEAVE_SAVE_TIMEOUT_MS = 800;

/**
 * Save the reading session (waiting at most `timeoutMs`), then navigate this tab to the
 * original. `navigate` defaults to `location.assign`, so the reader stays in history.
 */
export async function leaveForOriginal(
  target: string,
  save: () => Promise<void>,
  navigate: (url: string) => void = (url) => location.assign(url),
  timeoutMs = LEAVE_SAVE_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      save(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    // Leave anyway: the periodic saves have most of the place
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  navigate(target);
}
