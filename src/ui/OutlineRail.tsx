import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { HeadingNode, IReaderEngine } from '../shared/types';

export interface OutlineRailProps {
  engine: IReaderEngine;
}

const MAX_COLLAPSED_TICKS = 36;
const CLOSE_GRACE_MS = 120;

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
  // Sections marked unread: subscribe, then ask per heading
  void engine.unreadSections.value;

  const [expanded, setExpanded] = useState(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navRef = useRef<HTMLElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);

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

  const scheduleClose = () => {
    cancelScheduledClose();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setExpanded(false);
    }, CLOSE_GRACE_MS);
  };

  const handleFocusIn = () => {
    openCard();
  };

  const handleFocusOut = (e: FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && navRef.current?.contains(next)) {
      return;
    }
    scheduleClose();
  };

  return (
    <nav
      ref={navRef}
      class={`nova-outline-rail${expanded ? ' is-expanded' : ''}`}
      aria-label="Document outline"
      onMouseEnter={openCard}
      onMouseLeave={scheduleClose}
      onFocusIn={handleFocusIn}
      onFocusOut={handleFocusOut}
    >
      <div class="nova-outline-ticks" aria-hidden={expanded ? 'true' : undefined}>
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
              onClick={() => engine.navigate(h.startToken, 'outline')}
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
          onMouseEnter={openCard}
          onMouseLeave={scheduleClose}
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
                    onClick={() => engine.navigate(h.startToken, 'outline')}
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
