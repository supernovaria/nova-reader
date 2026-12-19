/**
 * "Continue on phone" in the extension popup (loaded lazily): builds the link from a stored
 * reading session's place, loading its document from IndexedDB for the six words and the
 * section name, and renders the card that replaces the Read tab's body.
 */
import { useEffect, useRef } from 'preact/hooks';
import {
  buildContinueLink,
  continueAvailability,
  NOVA_WEB_URL,
  type ContinueLink,
} from '../shared/continue-link';
import type { NovaDocument, ReadingSession } from '../shared/types';
import { storageClient } from '../storage/storage-client';
import { ContinueBody, ContinuePhoneIcon, placeLabel, placeQuote, qrSvgPath } from '../ui/ContinueCard';

export const MISSING_DOC_REASON = 'This document is no longer saved here. Open it again to continue on your phone.';

export type PopupContinueView =
  | {
      off: null;
      title: string;
      /** "3.2 Attention · 34 %", for the row and the card */
      label: string;
      link: ContinueLink;
      qr: { size: number; d: string };
      quote: string;
    }
  | {
      off: string;
      /** Short form for the row */
      short: string;
      title: string;
    };

export interface LoadContinueOptions {
  getDocument?: (docId: string) => Promise<NovaDocument | undefined>;
  webBase?: string;
}

export async function loadPopupContinue(session: ReadingSession, opts: LoadContinueOptions = {}): Promise<PopupContinueView> {
  const title = session.title || 'Untitled';
  const sessionAvail = continueAvailability({ meta: { url: session.url } } as Pick<NovaDocument, 'meta'>);
  if (!sessionAvail.ok) return { off: sessionAvail.reason, short: offShort(sessionAvail.kind), title };
  const doc = await (opts.getDocument ?? storageClient.getDocument)(session.docId).catch(() => undefined);
  if (!doc) return { off: MISSING_DOC_REASON, short: 'Not saved', title };
  const avail = continueAvailability(doc);
  if (!avail.ok) return { off: avail.reason, short: offShort(avail.kind), title };
  if (doc.tokens.length === 0) return { off: 'There is no text to continue yet.', short: 'No text', title };
  const link = buildContinueLink(opts.webBase ?? NOVA_WEB_URL, avail.url, doc, session.tokenIndex);
  return {
    off: null,
    title: doc.meta.title || title,
    label: placeLabel(doc, link),
    link,
    qr: qrSvgPath(link.href),
    quote: placeQuote(doc, link.token),
  };
}

function offShort(kind: 'no-url' | 'unreachable'): string {
  return kind === 'no-url' ? 'No web address' : 'Private address';
}

export interface PopupContinueCardProps {
  view: PopupContinueView | null;
  onBack: () => void;
}

const BackIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M15 6l-6 6 6 6" />
  </svg>
);

const CloseIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/** The card in place of the Read tab's body; Back, the close button and Escape return to the tab */
export function PopupContinueCard({ view, onBack }: PopupContinueCardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    (root?.querySelector<HTMLButtonElement>('.nova-continue-copy') ?? root?.querySelector<HTMLButtonElement>('.nova-popup-back'))?.focus({ preventScroll: true });
  }, [view !== null]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      onBack();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack]);

  return (
    <div ref={rootRef} class="nova-popup-continue" role="region" aria-label="Continue on phone">
      <button type="button" class="nova-popup-back" onClick={onBack}>
        {BackIcon}
        Read
      </button>
      <div class="nova-continue-head">
        <b>Continue on phone</b>
        <button type="button" class="nova-continue-close" title="Close (Esc)" aria-label="Close" onClick={onBack}>
          {CloseIcon}
        </button>
      </div>
      {view === null ? (
        <div class="nova-popup-continue-loading">Loading…</div>
      ) : (
        <>
          <div class="nova-popup-continue-title" title={view.title}>
            {view.title}
          </div>
          {view.off !== null ? (
            <div class="nova-continue-off">
              <ContinuePhoneIcon />
              <span>{view.off}</span>
            </div>
          ) : (
            <ContinueBody link={view.link} qr={view.qr} label={view.label} quote={view.quote} />
          )}
        </>
      )}
    </div>
  );
}
