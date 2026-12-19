import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { buildSearchIndex } from '../search/search-index';
import {
  type IReaderEngine,
  type NovaDocument,
  type ReaderMode,
  type ThemeChoice,
} from '../shared/types';
import { unreadTargetAt } from './unread-target';
import { updateSettings } from '../storage/settings-store';
import type { ActionId } from '../shared/actions';
import { keysText } from './feedback/key-hints';
import { buildContinueLink, continueAvailability, NOVA_WEB_URL } from '../shared/continue-link';
import { currentPlaceIndex, placeLabel } from './ContinueCard';

/** "On · C": state plus the current key, from the keymap */
function onOff(on: boolean, action?: ActionId): string {
  const key = action ? keysText(action, undefined, 1) : '';
  return `${on ? 'On' : 'Off'}${key ? ` · ${key}` : ''}`;
}

export interface CommandPaletteProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
  /** Opens the "Continue on phone" card; absent where it doesn't apply (the web reader) */
  onContinueOnPhone?: () => void;
}

interface PaletteItem {
  id: string;
  category: 'action' | 'heading' | 'text';
  label: string;
  detail?: string;
  badge?: string;
  keywords?: string;
  /** Shown but can't run; `detail` says why */
  disabled?: boolean;
  run: () => void;
}

const MAX_TEXT_MATCHES = 15;
/** The visual viewport this much shorter than the window: an on-screen keyboard is up */
const KEYBOARD_MIN_PX = 120;

/** The visible part of the window (above an on-screen keyboard), or null when it is all visible */
export function keyboardViewport(
  win: Pick<Window, 'innerHeight'> & { visualViewport?: Pick<VisualViewport, 'height' | 'offsetTop'> | null },
): { top: number; height: number } | null {
  const vv = win.visualViewport;
  if (!vv || !(vv.height > 0)) return null;
  if (win.innerHeight - vv.height < KEYBOARD_MIN_PX) return null;
  return { top: Math.round(vv.offsetTop), height: Math.round(vv.height) };
}

function fuzzyMatchScore(text: string, query: string): number {
  const hay = text.toLowerCase();
  const needle = query.toLowerCase().trim();
  if (!needle) return 1;

  const exactIdx = hay.indexOf(needle);
  if (exactIdx === 0) return 100;
  if (exactIdx > 0) return 80 - Math.min(30, exactIdx);

  // Word-prefix / multi-token match
  const parts = needle.split(/\s+/).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => hay.includes(p))) {
    return 60;
  }

  // Subsequence fuzzy match
  let qi = 0;
  for (let i = 0; i < hay.length && qi < needle.length; i++) {
    if (hay[i] === needle[qi]) qi++;
  }
  return qi === needle.length ? 30 : 0;
}

/** Text matches from the shared search index (the same one Ctrl/⌘+F uses) */
function searchDocumentText(
  doc: NovaDocument,
  query: string,
  onJump: (tokenIndex: number) => void,
): PaletteItem[] {
  if (query.trim().length < 2) return [];
  return buildSearchIndex(doc)
    .search(query, { limit: MAX_TEXT_MATCHES })
    .map((hit) => ({
      id: `text:${hit.startToken}:${hit.kind}:${hit.id}`,
      category: 'text' as const,
      label: `${hit.snippet.before}${hit.snippet.match}${hit.snippet.after}`,
      detail: hit.sectionTitle ? `${hit.sectionTitle} • #${hit.startToken + 1}` : `Word #${hit.startToken + 1}`,
      badge: hit.kind === 'text' ? 'Text' : hit.kind === 'caption' ? 'Caption' : hit.kind === 'footnote' ? 'Note' : hit.kind === 'table' ? 'Table' : 'Code',
      run: () => onJump(hit.startToken),
    }));
}

export function CommandPalette(props: CommandPaletteProps) {
  const { engine, open, onClose, onContinueOnPhone } = props;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** Phones: the part of the screen the on-screen keyboard leaves (null: no keyboard) */
  const [kb, setKb] = useState<{ top: number; height: number } | null>(null);

  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const mode = engine.mode.value;
  const targetRampActive = engine.targetRampActive.value;

  // Focus at once (still inside the tap that opened it, so a phone raises its keyboard),
  // and again on the next frame in case the dialog was not attached yet
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  // An on-screen keyboard covers the bottom of the window without resizing it: keep the
  // dialog in the part above it, so every result can be scrolled into reach
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const vv = window.visualViewport;
    const update = () => setKb(keyboardViewport(window));
    update();
    if (!vv) return;
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      setKb(null);
    };
  }, [open]);

  // The current section's mark (rebuild the list when either changes)
  const unreadMarks = engine.unreadSections.value;
  const sectionHeading = engine.activeHeadingIndex.value;
  const baseItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    const modes: ReadonlyArray<{ id: ReaderMode; name: string }> = [
      { id: 'rsvp', name: 'RSVP' },
      { id: 'guided', name: 'Guided' },
      { id: 'split', name: 'Split' },
      { id: 'prose', name: 'Reader (self-paced)' },
    ];
    for (const m of modes) {
      items.push({
        id: `mode:${m.id}`,
        category: 'action',
        label: `Switch mode: ${m.name}`,
        badge: mode === m.id ? 'Active' : 'Mode',
        keywords: `mode view ${m.id} ${m.name}`,
        run: () => engine.setMode(m.id),
      });
    }

    const themes: ReadonlyArray<{ id: ThemeChoice; name: string }> = [
      { id: 'system', name: 'Follow system' },
      { id: 'light', name: 'Light' },
      { id: 'sepia', name: 'Sepia' },
      { id: 'dark', name: 'Dark' },
      { id: 'oled', name: 'OLED black' },
    ];
    for (const t of themes) {
      items.push({
        id: `theme:${t.id}`,
        category: 'action',
        label: `Theme: ${t.name}`,
        badge: settings.theme === t.id ? 'Active' : 'Theme',
        keywords: `theme color appearance ${t.id} ${t.name}`,
        run: () => updateSettings({ theme: t.id }),
      });
    }

    items.push(
      {
        id: 'toggle:citations',
        category: 'action',
        label: 'Hide citations',
        badge: onOff(settings.skipCitations, 'toggle.citations'),
        keywords: 'citations academic brackets skip c',
        run: () => engine.toggleSkipCitations(),
      },
      {
        id: 'toggle:bionic',
        category: 'action',
        label: 'Bionic word starts',
        badge: onOff(settings.bionicMode),
        keywords: 'bionic bold stems saccade fixation',
        run: () => updateSettings({ bionicMode: !settings.bionicMode }),
      },
      {
        id: 'toggle:spotlight',
        category: 'action',
        label: 'Spotlight the active paragraph',
        badge: onOff(settings.spotlightDimming),
        keywords: 'spotlight dimming focus paragraph',
        run: () => updateSettings({ spotlightDimming: !settings.spotlightDimming }),
      },
      {
        id: 'toggle:adaptive',
        category: 'action',
        label: 'Adaptive pacing',
        badge: onOff(settings.adaptivePacing),
        keywords: 'adaptive complexity pacing throttle speed',
        run: () => updateSettings({ adaptivePacing: !settings.adaptivePacing }),
      },
      {
        id: 'toggle:ramp',
        category: 'action',
        label: 'Speed ramp to target',
        badge: onOff(targetRampActive, 'speed.toggleRamp'),
        keywords: 'target wpm ramp speed accelerate w',
        run: () => {
          if (!targetRampActive && settings.targetWpm <= 0) {
            updateSettings({ targetWpm: Math.min(1500, settings.wpm + 100) });
          }
          engine.toggleTargetRamp();
        },
      },
      {
        id: 'toggle:tts',
        category: 'action',
        label: 'Read aloud',
        badge: onOff(settings.ttsEnabled, 'toggle.tts'),
        keywords: 'tts speech audio voice read aloud v',
        run: () => engine.toggleTts(),
      },
    );

    if (doc && doc.tokens.length > 0) {
      items.push(
        {
          id: 'action:bookmark',
          category: 'action',
          label: 'Bookmark this sentence',
          badge: keysText('bookmark.sentence', undefined, 1) || 'Bookmark',
          keywords: 'bookmark highlight save sentence b',
          run: () => {
            void engine.bookmarkCurrentSentence();
          },
        },
        {
          id: 'action:try-blink',
          category: 'action',
          label: 'Try blink nudge',
          badge: settings.blinkNudgeStyle === 'flash' ? 'Flash' : settings.blinkNudgeStyle === 'flash-invert' ? 'Inverted' : 'Fade',
          keywords: 'blink nudge flash fade eyes try test preview',
          run: () => engine.tryBlinkNudge(),
        },
        {
          id: 'action:copy-highlights',
          category: 'action',
          label: 'Copy highlights as Markdown',
          badge: 'Export',
          keywords: 'copy export markdown obsidian highlights',
          run: () => {
            const md = engine.exportHighlightsMarkdown();
            if (md && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(md);
            }
          },
        },
      );

      if (onContinueOnPhone) {
        const avail = continueAvailability(doc);
        let detail: string = avail.ok ? '' : avail.reason;
        if (avail.ok) {
          const link = buildContinueLink(NOVA_WEB_URL, avail.url, doc, currentPlaceIndex(engine));
          detail = `QR code and link · opens at ${placeLabel(doc, link)}`;
        }
        items.push({
          id: 'action:continue-on-phone',
          category: 'action',
          label: 'Continue on phone',
          detail,
          badge: keysText('doc.continueOnPhone', undefined, 1) || 'Phone',
          keywords: 'continue phone mobile qr code link handoff send device share',
          disabled: !avail.ok,
          run: onContinueOnPhone,
        });
      }

      // The current section: mark it unread (skipped) or read again
      const section = unreadTargetAt(engine, engine.displayIndex.value);
      if (section) {
        items.push({
          id: 'action:toggle-unread',
          category: 'action',
          label: section.unread ? `Mark as read: ${section.title}` : `Mark section as unread: ${section.title}`,
          badge: section.unread ? 'Unread' : 'Section',
          keywords: 'unread read skip skipped section mark',
          run: () => engine.toggleUnread(section.key),
        });
      }

      for (const h of doc.headings) {
        items.push({
          id: `heading:${h.headingIndex}`,
          category: 'heading',
          label: `Jump to: ${h.title}`,
          badge: `H${h.level}`,
          keywords: `heading section jump ${h.title}`,
          run: () => engine.navigate(h.startToken, 'palette'),
        });
      }
    }

    return items;
  }, [doc, settings, mode, targetRampActive, engine, unreadMarks, sectionHeading, open, onContinueOnPhone]);

  const filteredItems = useMemo<PaletteItem[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) return baseItems;

    const scored = baseItems
      .map((item) => ({
        item,
        score: Math.max(
          fuzzyMatchScore(item.label, trimmed),
          item.keywords ? fuzzyMatchScore(item.keywords, trimmed) : 0,
        ),
      }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);

    const textMatches =
      doc && trimmed.length >= 2
        ? searchDocumentText(doc, trimmed, (idx) => engine.navigate(idx, 'palette'))
        : [];

    return [...scored, ...textMatches];
  }, [baseItems, query, doc, engine]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector('.nova-palette-item.is-active') as HTMLElement | null;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, filteredItems.length]);

  if (!open) return null;

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item || item.disabled) return;
    item.run();
    onClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredItems.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredItems.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filteredItems[activeIndex]);
    }
  };

  return (
    <div
      class={`nova-palette-backdrop${kb ? ' is-keyboard' : ''}`}
      style={kb ? { top: `${kb.top}px`, height: `${kb.height}px`, bottom: 'auto' } : undefined}
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        class="nova-palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div class="nova-palette-search-row">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            class="nova-palette-input"
            placeholder="Type a command, heading, or search article text…"
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
            aria-label="Search commands, headings, and document text"
            autoComplete="off"
            autoCapitalize="off"
            spellcheck={false}
            enterKeyHint="go"
          />
          <kbd class="nova-palette-esc">Esc</kbd>
          {/* Touch screens have no Esc key: a close button (hidden where there is a mouse) */}
          <button type="button" class="nova-palette-close" onClick={onClose} aria-label="Close" title="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div ref={listRef} class="nova-palette-list" role="listbox">
          {filteredItems.length === 0 ? (
            <div class="nova-palette-empty">
              No matching commands, headings, or text found.
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = idx === activeIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={item.disabled ? 'true' : undefined}
                  class={`nova-palette-item${isSelected ? ' is-active' : ''}${item.disabled ? ' is-disabled' : ''}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeItem(item)}
                >
                  <div class="nova-palette-item-main">
                    <span class="nova-palette-item-label">{item.label}</span>
                    {item.detail && (
                      <span class="nova-palette-item-detail">{item.detail}</span>
                    )}
                  </div>
                  {item.badge && (
                    <span class={`nova-palette-badge is-${item.category}`}>
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
