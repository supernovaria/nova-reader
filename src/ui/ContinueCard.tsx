/**
 * "Continue on phone": a QR code and a link that open this article in the web reader at
 * the place you are reading now (src/shared/continue-link.ts). Opened from the command
 * palette or the reading context menu; it never moves the reading position. The QR sits on
 * a white tile in every theme (inverted codes fail on some phone cameras).
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { encode } from 'uqr';
import {
  buildContinueLink,
  continueAvailability,
  NOVA_WEB_URL,
  type ContinueLink,
} from '../shared/continue-link';
import { TokenFlag, type IReaderEngine, type NovaDocument } from '../shared/types';
import { tokensToText } from './ContextMenu';

export interface ContinueCardProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
  /** Base of the web reader (tests and local checks); the build constant otherwise */
  webBase?: string;
}

/**
 * The place to hand over: whichever moved last, as Play from Reader uses it (the cursor
 * in paced modes; in Reader the scrolled reading position, which moving the line clears).
 * Read without subscribing, so a caller's render doesn't follow every word.
 */
export function currentPlaceIndex(engine: IReaderEngine): number {
  const cur = engine.currentIndex.peek();
  if (engine.mode.peek() === 'prose') return engine.readingPosition.peek() ?? cur;
  return cur;
}

/** Quiet zone of the code, in modules */
const QR_MARGIN = 4;

/** One SVG path for the dark modules (error correction M) */
export function qrSvgPath(text: string): { size: number; d: string } {
  const qr = encode(text, { ecc: 'M', border: 0 });
  let d = '';
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.data[r][c]) d += `M${c + QR_MARGIN} ${r + QR_MARGIN}h1v1h-1z`;
    }
  }
  return { size: qr.size + 2 * QR_MARGIN, d };
}

/** "3.2 Attention · 34 %" */
export function placeLabel(doc: NovaDocument, link: ContinueLink): string {
  const h = doc.tokens[link.token]?.headingIndex ?? -1;
  const title = h >= 0 ? doc.headings[h]?.title : undefined;
  const pct = `${Math.round(link.place.at)} %`;
  return title ? `${title} · ${pct}` : pct;
}

/** A few words of the text from the place on, as it reads */
export function placeQuote(doc: NovaDocument, token: number): string {
  // Up to ten words, within the paragraph the place is in
  let end = Math.min(doc.tokens.length - 1, token + 9);
  for (let i = token; i < end; i++) {
    if (doc.tokens[i].flags & TokenFlag.BlockEnd) {
      end = i;
      break;
    }
  }
  const text = tokensToText(doc, token, end);
  return text ? `“…${text}…”` : '';
}

const PhoneIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect width="12" height="19" x="6" y="2.5" rx="2" />
    <path d="M11 18.5h2" />
  </svg>
);

export function ContinueCard({ engine, open, onClose, webBase }: ContinueCardProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const doc = engine.doc.value;

  // A snapshot of the place when the card opens
  const view = useMemo(() => {
    if (!open || !doc) return null;
    const avail = continueAvailability(doc);
    if (!avail.ok || doc.tokens.length === 0) {
      return { off: avail.ok ? 'There is no text to continue yet.' : avail.reason } as const;
    }
    const link = buildContinueLink(webBase ?? NOVA_WEB_URL, avail.url, doc, currentPlaceIndex(engine));
    return {
      off: null,
      link,
      qr: qrSvgPath(link.href),
      label: placeLabel(doc, link),
      quote: placeQuote(doc, link.token),
    } as const;
  }, [open, doc]);

  useEffect(() => {
    if (!open) {
      setCopied(false);
      return;
    }
    const card = cardRef.current;
    (card?.querySelector<HTMLButtonElement>('.nova-continue-copy') ?? card?.querySelector<HTMLButtonElement>('.nova-continue-close'))?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => () => {
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
  }, []);

  if (!open || !view) return null;

  const copy = () => {
    if (view.off !== null) return;
    const done = () => {
      setCopied(true);
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopied(false);
      }, 2000);
    };
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clip?.writeText) void clip.writeText(view.link.href).then(done, () => undefined);
  };

  return (
    <div class="nova-continue-backdrop" onClick={onClose}>
      <div
        ref={cardRef}
        class="nova-continue-card"
        role="dialog"
        aria-modal="true"
        aria-label="Continue on phone"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="nova-continue-head">
          <b>Continue on phone</b>
          <button type="button" class="nova-continue-close" title="Close (Esc)" aria-label="Close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
        {view.off !== null ? (
          <div class="nova-continue-off">
            {PhoneIcon}
            <span>{view.off}</span>
          </div>
        ) : (
          <>
            <div class="nova-continue-qr">
              <svg
                viewBox={`0 0 ${view.qr.size} ${view.qr.size}`}
                shape-rendering="crispEdges"
                role="img"
                aria-label="QR code for the continue link"
              >
                <rect width="100%" height="100%" fill="#fff" />
                <path d={view.qr.d} fill="#111" />
              </svg>
            </div>
            <div class="nova-continue-at">
              <span class="nova-continue-at-label">Opens at</span>
              <span class="nova-continue-at-place">{view.label}</span>
              {view.quote ? <span class="nova-continue-at-quote">{view.quote}</span> : null}
            </div>
            <div class="nova-continue-link">
              <span class="nova-continue-url" title={view.link.href}>
                {view.link.short}
              </span>
              <button type="button" class={`nova-continue-copy${copied ? ' is-done' : ''}`} onClick={copy}>
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
            <div class="nova-continue-foot">Your phone loads the page itself. Nothing is stored or synced.</div>
          </>
        )}
      </div>
    </div>
  );
}

export interface ContinueBodyProps {
  link: ContinueLink;
  qr: { size: number; d: string };
  label: string;
  quote: string;
}

/**
 * The card's body without its frame and head (QR, place, link, foot), for the extension
 * popup, which shows it in place of its tab body.
 */
export function ContinueBody({ link, qr, label, quote }: ContinueBodyProps) {
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (copyTimer.current !== null) clearTimeout(copyTimer.current);
  }, []);
  const copy = () => {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clip?.writeText) return;
    void clip.writeText(link.href).then(() => {
      setCopied(true);
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopied(false);
      }, 2000);
    }, () => undefined);
  };
  return (
    <>
      <div class="nova-continue-qr">
        <svg viewBox={`0 0 ${qr.size} ${qr.size}`} shape-rendering="crispEdges" role="img" aria-label="QR code for the continue link">
          <rect width="100%" height="100%" fill="#fff" />
          <path d={qr.d} fill="#111" />
        </svg>
      </div>
      <div class="nova-continue-at">
        <span class="nova-continue-at-label">Opens at</span>
        <span class="nova-continue-at-place">{label}</span>
        {quote ? <span class="nova-continue-at-quote">{quote}</span> : null}
      </div>
      <div class="nova-continue-link">
        <span class="nova-continue-url" title={link.href}>
          {link.short}
        </span>
        <button type="button" class={`nova-continue-copy${copied ? ' is-done' : ''}`} onClick={copy}>
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
      <div class="nova-continue-foot">Your phone loads the page itself. Nothing is stored or synced.</div>
    </>
  );
}

/** The phone glyph of the "can't continue" state */
export function ContinuePhoneIcon() {
  return PhoneIcon;
}
