/**
 * Phone layouts: a touch-only device whose viewport is phone sized gets its own chrome
 * (compact top band, bottom row with a pull-up sheet). Desktop windows, the extension's
 * side panel and tablets keep the desktop chrome, however narrow, because they have a
 * mouse and keys.
 */
import { useEffect, useState } from 'preact/hooks';

export type PhoneLayout = 'portrait' | 'landscape' | null;

/** Portrait phones are at most this wide */
export const PHONE_MAX_WIDTH = 600;
/** Landscape phones are at most this tall (Pixel 7: 412, iPhone Pro Max: 430) */
export const PHONE_MAX_LANDSCAPE_HEIGHT = 500;
/**
 * Only touch-only devices get the phone chrome. Set to false to give narrow desktop
 * windows the phone layout too.
 */
export const PHONE_NEEDS_TOUCH = true;

export interface ViewportInfo {
  width: number;
  height: number;
  /** `(hover: none) and (pointer: coarse)`: no mouse, a finger */
  touchOnly: boolean;
}

export function phoneLayoutFor(v: ViewportInfo): PhoneLayout {
  if (PHONE_NEEDS_TOUCH && !v.touchOnly) return null;
  if (!(v.width > 0 && v.height > 0)) return null;
  if (v.width > v.height) return v.height <= PHONE_MAX_LANDSCAPE_HEIGHT ? 'landscape' : null;
  return v.width <= PHONE_MAX_WIDTH ? 'portrait' : null;
}

const TOUCH_ONLY_QUERY = '(hover: none) and (pointer: coarse)';

export function readViewport(): ViewportInfo {
  if (typeof window === 'undefined') return { width: 0, height: 0, touchOnly: false };
  const touchOnly = typeof window.matchMedia === 'function' ? window.matchMedia(TOUCH_ONLY_QUERY).matches : false;
  return { width: window.innerWidth, height: window.innerHeight, touchOnly };
}

/** The current phone layout, following rotation and resizes */
export function usePhoneLayout(): PhoneLayout {
  const [layout, setLayout] = useState<PhoneLayout>(() => phoneLayoutFor(readViewport()));
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setLayout(phoneLayoutFor(readViewport()));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(TOUCH_ONLY_QUERY) : null;
    mq?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
      mq?.removeEventListener?.('change', update);
    };
  }, []);
  return layout;
}
