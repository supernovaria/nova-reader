/**
 * The start screen's command list (Ctrl/⌘+K or the ⌘ button): the reader's palette look, with
 * the things you might do before reading (continue, open, theme, speed, settings, other
 * documents). Loaded lazily with the other start-screen panels.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { readViewport } from '../../ui/phone/phone-layout';

export interface StartCommand {
  id: string;
  label: string;
  detail?: string;
  /** A key that does the same, shown as a badge */
  badge?: string;
  keywords?: string;
  run: () => void;
}

export interface StartCommandsProps {
  commands: StartCommand[];
  onClose: () => void;
}

export function filterCommands(commands: StartCommand[], query: string): StartCommand[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return commands;
  return commands.filter((c) => {
    const hay = `${c.label} ${c.detail ?? ''} ${c.keywords ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export function StartCommands(props: StartCommandsProps) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const items = filterCommands(props.commands, query);
  const index = Math.min(active, Math.max(0, items.length - 1));

  // No keyboard popping up on a phone: typing is optional there
  useEffect(() => {
    if (!readViewport().touchOnly) inputRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    listRef.current?.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest' });
  }, [index]);

  const run = (c: StartCommand | undefined) => {
    if (!c) return;
    props.onClose();
    c.run();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    } else if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault();
      setActive((index + 1) % items.length);
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault();
      setActive((index - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(items[index]);
    }
  };

  return (
    <div class="nova-palette-backdrop nw-cmds" onClick={props.onClose} onKeyDown={onKeyDown}>
      <div class="nova-palette-dialog" role="dialog" aria-modal="true" aria-label="Commands" onClick={(e) => e.stopPropagation()}>
        <div class="nova-palette-search-row">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            class="nova-palette-input"
            placeholder="Type a command or a document"
            aria-label="Search commands and documents"
            value={query}
            onInput={(e) => {
              setQuery(e.currentTarget.value);
              setActive(0);
            }}
            autoComplete="off"
            autoCapitalize="off"
            spellcheck={false}
            enterKeyHint="go"
          />
          <kbd class="nova-palette-esc">Esc</kbd>
          <button type="button" class="nova-palette-close" onClick={props.onClose} aria-label="Close" title="Close">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div ref={listRef} class="nova-palette-list" role="listbox">
          {items.length === 0 ? (
            <div class="nova-palette-empty">Nothing matches.</div>
          ) : (
            items.map((c, i) => (
              <button
                key={c.id}
                type="button"
                role="option"
                aria-selected={i === index}
                class={`nova-palette-item${i === index ? ' is-active' : ''}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => run(c)}
              >
                <div class="nova-palette-item-main">
                  <span class="nova-palette-item-label">{c.label}</span>
                  {c.detail ? <span class="nova-palette-item-detail">{c.detail}</span> : null}
                </div>
                {c.badge ? <span class="nova-palette-badge is-action">{c.badge}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
