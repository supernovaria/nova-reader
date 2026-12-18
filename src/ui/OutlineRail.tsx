import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { HeadingNode, IReaderEngine, ReaderMode } from '../shared/types';
import type { PhoneLayout } from './phone/phone-layout';

export interface OutlineRailProps {
  engine: IReaderEngine;
  /** Phone chrome (touch-only, phone sized): the rail follows `phoneRailVisibility` */
  layout?: PhoneLayout;
  /** The shell's calm state (chrome faded while reading) */
  calm?: boolean;
}

/** How the outline rail shows on a phone: full, faint like the calm chrome, or gone */
export type RailVisibility = 'shown' | 'faded' | 'hidden';

/**
 * Phones: the rail sits at the screen edge in every mode. Awake chrome (paused, tapped,
 * an overlay open) shows it in full; calm chrome fades it; RSVP while playing hides it,
 * because the reader looks only at the one word. An open outline card always shows.
 */
export function phoneRailVisibility(s: {
  mode: ReaderMode;
  playing: boolean;
  calm: boolean;
  expanded: boolean;
}): RailVisibility {
  if (s.expanded || !s.calm) return 'shown';
  if (s.mode === 'rsvp' && s.playing) return 'hidden';
  return 'faded';
}

const MAX_COLLAPSED_TICKS = 36;
const CLOSE_GRACE_MS = 120;
/** Mouse events this soon after a touch are the browser's emulation of that touch */
const TOUCH_MOUSE_GHOST_MS = 800;

/** Keyboard focus (Tab) rather than focus from a tap or click */
function isKeyboardFocus(el: EventTarget | null): boolean {
  if (!(el instanceof Element)) return true;
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  }
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

function selectCollapsedTicks(
  headings: HeadingNode[],
  activeHeadingIndex: number,
): HeadingNode[] {
  if (headings.length <= MAX_COLLAPSED_TICKS) return headings;

  const primary = headings.filter((h) => h.level <= 3);
  if (primary.length <= MAX_COLLAPSED_TICKS) {
    const remainingBudget = MAX_COLLAPSED_TICKS - primary.length;
    const secondary = headings.filter((h) => h.level >= 4);
    const chosenSecondary = new Set<number>();

    if (remainingBudget > 0 && secondary.length > 0) {
      const step = secondary.length / remainingBudget;
      for (let i = 0; i < remainingBudget; i++) {
        const idx = Math.min(secondary.length - 1, Math.floor(i * step));
        chosenSecondary.add(secondary[idx].headingIndex);
      }
    }
    if (activeHeadingIndex >= 0) {
      chosenSecondary.add(activeHeadingIndex);
    }

    return headings.filter(
      (h) => h.level <= 3 || chosenSecondary.has(h.headingIndex),
    );
  }

  // Even if H1-H3 alone exceed 36, prioritize H1-H2 + sampled H3 + active
  const stride = Math.ceil(headings.length / MAX_COLLAPSED_TICKS);
  return headings.filter(
    (h, idx) =>
      h.level === 1 ||
      h.headingIndex === activeHeadingIndex ||
      idx % stride === 0,
  );
}

export function OutlineRail(props: OutlineRailProps) {
  const { engine } = props;
  const doc = engine.doc.value;
  const currentIndex = engine.displayIndex.value;
  const activeHeadingIndex = engine.activeHeadingIndex.value;
  const mode = engine.mode.value;
  const playing = engine.playing.value;
  // Sections marked unread: subscribe, then ask per heading
  void engine.unreadSections.value;

  const [expanded, setExpanded] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);
  /** When a finger last touched the rail (0: never) */
  const lastTouchRef = useRef(0);
  const touchedRecently = () => Date.now() - lastTouchRef.current < TOUCH_MOUSE_GHOST_MS;

  const headings = doc?.headings ?? [];

  const collapsedTicks = useMemo(
    () => selectCollapsedTicks(headings, activeHeadingIndex),
    [headings, activeHeadingIndex],
  );

  const minLevel = useMemo(() => {
    if (headings.length === 0) return 1;
    return headings.reduce((min, h) => Math.min(min, h.level), 6);
  }, [headings]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (expanded && activeItemRef.current) {
      activeItemRef.current.scrollIntoView({ block: 'nearest' });
    }
  }, [expanded]);

  // On touch there is no mouseleave to close the card: a press anywhere outside closes it
  useEffect(() => {
    if (!expanded) return;
    const nav = navRef.current;
    const doc = nav?.ownerDocument;
    if (!nav || !doc) return;
    const onDown = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.includes(nav) || nav.contains(e.target as Node)) return;
      setExpanded(false);
    };
    doc.addEventListener('pointerdown', onDown, true);
    return () => doc.removeEventListener('pointerdown', onDown, true);
  }, [expanded]);

  if (!doc || headings.length === 0) {
    return null;
  }

  const cancelScheduledClose = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const openCard = () => {
    cancelScheduledClose();
    setExpanded(true);
  };

  // A tap's emulated mouseenter / focus must not open the card on its own: on a phone the
  // card would stay up with nothing to close it. Taps open it explicitly (tick click).
  const handleMouseEnter = () => {
    if (touchedRecently()) return;
    openCard();
  };

  const handleMouseLeave = () => {
    if (touchedRecently()) return;
    scheduleClose();
  };

  const handlePointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'touch' || e.pointerType === 'pen') lastTouchRef.current = Date.now();
  };

  /** A tick: jumps with a mouse; with a finger the first tap opens the outline instead */
  const handleTickClick = (h: HeadingNode) => {
    if (touchedRecently() && !expanded) {
      openCard();
      return;
    }
    engine.navigate(h.startToken, 'outline');
  };

  /** A row in the card: jumps; on touch the card then closes (no mouseleave there) */
  const handleItemClick = (h: HeadingNode) => {
    engine.navigate(h.startToken, 'outline');
    if (touchedRecently()) {
      cancelScheduledClose();
      setExpanded(false);
    }
  };

  const scheduleClose = () => {
    cancelScheduledClose();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setExpanded(false);
    }, CLOSE_GRACE_MS);
  };

  /** On touch the whole rail is the target (the ticks are a few px tall): a tap opens the card */
  const handleTicksClick = () => {
    if (touchedRecently() && !expanded) openCard();
  };

  const handleFocusIn = (e: FocusEvent) => {
    if (touchedRecently() || !isKeyboardFocus(e.target)) return;
    openCard();
  };

  const handleFocusOut = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && navRef.current?.contains(next)) {
      return;
    }
    scheduleClose();
  };

  const visibility = props.layout
    ? phoneRailVisibility({ mode, playing, calm: Boolean(props.calm), expanded })
    : undefined;

  return (
    <nav
      ref={navRef}
      class={`nova-outline-rail${expanded ? ' is-expanded' : ''}`}
      data-rail={visibility}
      aria-label="Document outline"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDown={handlePointerDown}
      onFocusIn={handleFocusIn}
      onFocusOut={handleFocusOut}
    >
      <div class="nova-outline-ticks" aria-hidden={expanded ? 'true' : undefined} onClick={handleTicksClick}>
        {collapsedTicks.map((h) => {
          const isActive = activeHeadingIndex === h.headingIndex;
          const isPast = !isActive && h.endToken <= currentIndex;
          const levelClass = `nova-outline-tick-h${Math.min(4, h.level)}`;
          const unread = engine.unreadSectionAt(h.startToken) !== null;
          return (
            <button
              key={h.headingIndex}
              type="button"
              class={`nova-outline-tick ${levelClass}${isActive ? ' is-active' : ''}${isPast ? ' is-past' : ''}${unread ? ' is-unread' : ''}`}
              onClick={() => handleTickClick(h)}
              aria-label={`Jump to ${h.title}`}
              title={h.title}
            />
          );
        })}
      </div>

      {expanded && (
        <div
          class="nova-outline-card"
          role="region"
          aria-label="Document sections"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
        >
          <div class="nova-outline-card-header">
            <span>Outline</span>
            <span class="nova-outline-count">{headings.length}</span>
          </div>
          <div class="nova-outline-list">
            {headings.map((h) => {
              const isActive = activeHeadingIndex === h.headingIndex;
              const isPast = !isActive && h.endToken <= currentIndex;
              const remMs = engine.getRangeDurationMs(
                Math.max(currentIndex, h.startToken),
                h.endToken,
              );
              const indentPx = 12 + (h.level - minLevel) * 12;
              // Marked unread itself, or inside a marked section
              const markedKey = engine.unreadSectionAt(h.startToken);
              const unread = markedKey !== null;
              const toggleKey = markedKey ?? h.startToken;

              return (
                <div key={h.headingIndex} class={`nova-outline-row${unread ? ' is-unread' : ''}`}>
                  <button
                    ref={isActive ? activeItemRef : undefined}
                    type="button"
                    class={`nova-outline-item${isActive ? ' is-active' : ''}${isPast ? ' is-past' : ''}${unread ? ' is-unread' : ''}`}
                    style={{ paddingLeft: `${indentPx}px` }}
                    onClick={() => handleItemClick(h)}
                  >
                    <span class="nova-outline-item-title">{h.title}</span>
                    <span class="nova-outline-item-eta">
                      {unread ? 'Unread' : isPast ? 'Done' : formatDuration(remMs)}
                    </span>
                  </button>
                  {/* Shown on hover over the row, in place of the time (no shift) */}
                  <button
                    type="button"
                    class={`nova-outline-unread-toggle${unread ? ' is-on' : ''}`}
                    title={unread ? 'Mark as read' : 'Mark section as unread'}
                    aria-label={unread ? `Mark ${h.title} as read` : `Mark ${h.title} as unread`}
                    onClick={() => engine.toggleUnread(toggleKey)}
                  >
                    {unread ? 'Read' : 'Unread'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </nav>
  );
}
