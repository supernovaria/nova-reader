import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  TokenFlag,
  type IReaderEngine,
  type NovaDocument,
  type ReaderMode,
  type ThemeChoice,
} from '../shared/types';
import { updateSettings } from '../storage/settings-store';

export interface CommandPaletteProps {
  engine: IReaderEngine;
  open: boolean;
  onClose: () => void;
}

interface PaletteItem {
  id: string;
  category: 'action' | 'heading' | 'text';
  label: string;
  detail?: string;
  badge?: string;
  keywords?: string;
  run: () => void;
}

const MAX_TEXT_MATCHES = 15;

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

function buildSnippet(doc: NovaDocument, startIdx: number, matchSpan: number): string {
  const from = Math.max(0, startIdx - 3);
  const to = Math.min(doc.tokens.length - 1, startIdx + matchSpan + 3);
  const words: string[] = [];
  for (let i = from; i <= to; i++) {
    const t = doc.tokens[i];
    if (!t || (t.flags & TokenFlag.InspectableMedia)) continue;
    words.push(t.display);
  }
  const prefix = from > 0 ? '…' : '';
  const suffix = to < doc.tokens.length - 1 ? '…' : '';
  return `${prefix}${words.join(' ')}${suffix}`;
}

function searchDocumentText(
  doc: NovaDocument,
  query: string,
  onJump: (tokenIndex: number) => void,
): PaletteItem[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2 || doc.tokens.length === 0) return [];

  const queryWords = q.split(/\s+/).filter(Boolean);
  if (queryWords.length === 0) return [];

  const results: PaletteItem[] = [];
  const tokens = doc.tokens;

  for (let i = 0; i < tokens.length && results.length < MAX_TEXT_MATCHES; i++) {
    const tok = tokens[i];
    if (tok.flags & TokenFlag.InspectableMedia) continue;

    if (queryWords.length === 1) {
      if (!tok.display.toLowerCase().includes(queryWords[0])) continue;
      const headingTitle =
        tok.headingIndex >= 0 && doc.headings[tok.headingIndex]
          ? doc.headings[tok.headingIndex].title
          : undefined;
      results.push({
        id: `text:${i}`,
        category: 'text',
        label: buildSnippet(doc, i, 1),
        detail: headingTitle ? `${headingTitle} • #${i + 1}` : `Word #${i + 1}`,
        badge: 'Text',
        run: () => onJump(i),
      });
    } else {
      if (!tok.display.toLowerCase().includes(queryWords[0])) continue;
      let matched = true;
      let cursor = i;
      for (let w = 1; w < queryWords.length; w++) {
        cursor++;
        while (cursor < tokens.length && (tokens[cursor].flags & TokenFlag.InspectableMedia)) {
          cursor++;
        }
        if (
          cursor >= tokens.length ||
          !tokens[cursor].display.toLowerCase().includes(queryWords[w])
        ) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      const headingTitle =
        tok.headingIndex >= 0 && doc.headings[tok.headingIndex]
          ? doc.headings[tok.headingIndex].title
          : undefined;
      results.push({
        id: `text:${i}`,
        category: 'text',
        label: buildSnippet(doc, i, cursor - i + 1),
        detail: headingTitle ? `${headingTitle} • #${i + 1}` : `Word #${i + 1}`,
        badge: 'Match',
        run: () => onJump(i),
      });
    }
  }

  return results;
}

export function CommandPalette(props: CommandPaletteProps) {
  const { engine, open, onClose } = props;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const mode = engine.mode.value;
  const targetRampActive = engine.targetRampActive.value;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  const baseItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];

    const modes: ReadonlyArray<{ id: ReaderMode; name: string }> = [
      { id: 'rsvp', name: 'Focus RSVP' },
      { id: 'guided', name: 'Guided Context' },
      { id: 'split', name: 'Split View' },
      { id: 'prose', name: 'Reader (self-paced)' },
    ];
    for (const m of modes) {
      items.push({
        id: `mode:${m.id}`,
        category: 'action',
        label: `Switch Mode: ${m.name}`,
        badge: mode === m.id ? 'Active' : 'Mode',
        keywords: `mode view ${m.id} ${m.name}`,
        run: () => engine.setMode(m.id),
      });
    }

    const themes: ReadonlyArray<{ id: ThemeChoice; name: string }> = [
      { id: 'system', name: 'System Auto' },
      { id: 'light', name: 'Paper Light' },
      { id: 'sepia', name: 'Warm Sepia' },
      { id: 'dark', name: 'Charcoal Dark' },
      { id: 'oled', name: 'OLED Black' },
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
        label: 'Toggle Skip Citations',
        badge: settings.skipCitations ? 'ON (C)' : 'OFF (C)',
        keywords: 'citations academic brackets skip c',
        run: () => engine.toggleSkipCitations(),
      },
      {
        id: 'toggle:bionic',
        category: 'action',
        label: 'Toggle Bionic Fixation Stems',
        badge: settings.bionicMode ? 'ON' : 'OFF',
        keywords: 'bionic bold stems saccade fixation',
        run: () => updateSettings({ bionicMode: !settings.bionicMode }),
      },
      {
        id: 'toggle:spotlight',
        category: 'action',
        label: 'Toggle Spotlight Active Paragraph',
        badge: settings.spotlightDimming ? 'ON' : 'OFF',
        keywords: 'spotlight dimming focus paragraph',
        run: () => updateSettings({ spotlightDimming: !settings.spotlightDimming }),
      },
      {
        id: 'toggle:adaptive',
        category: 'action',
        label: 'Toggle Adaptive Complexity Pacing',
        badge: settings.adaptivePacing ? 'ON' : 'OFF',
        keywords: 'adaptive complexity pacing throttle speed',
        run: () => updateSettings({ adaptivePacing: !settings.adaptivePacing }),
      },
      {
        id: 'toggle:ramp',
        category: 'action',
        label: 'Toggle Target WPM Ramp',
        badge: targetRampActive ? 'ON (W)' : 'OFF (W)',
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
        label: 'Toggle Read Aloud TTS Audio',
        badge: settings.ttsEnabled ? 'ON (V)' : 'OFF (V)',
        keywords: 'tts speech audio voice read aloud v',
        run: () => engine.toggleTts(),
      },
    );

    if (doc && doc.tokens.length > 0) {
      items.push(
        {
          id: 'action:bookmark',
          category: 'action',
          label: 'Bookmark Current Sentence',
          badge: 'B',
          keywords: 'bookmark highlight save sentence b',
          run: () => {
            void engine.bookmarkCurrentSentence();
          },
        },
        {
          id: 'action:copy-highlights',
          category: 'action',
          label: 'Copy Highlights as Markdown',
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

      for (const h of doc.headings) {
        items.push({
          id: `heading:${h.headingIndex}`,
          category: 'heading',
          label: `Jump to: ${h.title}`,
          badge: `H${h.level}`,
          keywords: `heading section jump ${h.title}`,
          run: () => engine.seekToToken(h.startToken),
        });
      }
    }

    return items;
  }, [doc, settings, mode, targetRampActive, engine]);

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
        ? searchDocumentText(doc, trimmed, (idx) => engine.seekToToken(idx))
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
    if (!item) return;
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
      class="nova-palette-backdrop"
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
          />
          <kbd class="nova-palette-esc">Esc</kbd>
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
                  class={`nova-palette-item${isSelected ? ' is-active' : ''}`}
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
