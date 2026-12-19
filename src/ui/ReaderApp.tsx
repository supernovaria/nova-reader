import type { JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { actionDef, type ActionId } from '../shared/actions';
import { fontStack, resolveTheme } from '../shared/settings';
import type {
  IReaderEngine,
  LineNav,
  ProseContextMenuRequest,
  ReaderMode,
  ReaderSurface,
  RuntimeMessage,
} from '../shared/types';
import { updateSettings } from '../storage/settings-store';
import { CommandPalette } from './CommandPalette';
import { ContextMenu } from './ContextMenu';
import { ContinueCard } from './ContinueCard';
import { platform } from '../platform';
import { ControlBar } from './ControlBar';
import { FileDropZone } from './FileDropZone';
import { HighlightsPopover } from './HighlightsPopover';
import { MediaInspector } from './MediaInspector';
import { OutlineRail } from './OutlineRail';
import { ProseStage } from './ProseStage';
import { RsvpStage } from './RsvpStage';
import { SplitStage } from './SplitStage';
import { TopHud } from './TopHud';
import { SettingsPopover } from './settings/SettingsPopover';
import { HoverCardLayer } from './cards/HoverCardLayer';
import { closeHoverCard, hoverCard, openCardAt, toggleNearestCard } from './cards/hover-state';
import { CompletionReward } from './feedback/CompletionReward';
import { CelebrationLayer } from './feedback/CelebrationLayer';
import { NudgeCue } from './feedback/NudgeCue';
import { SectionCard } from './feedback/SectionCard';
import { useKeyDispatcher, type ActionHandler } from './keys/useKeyDispatcher';
import { keyHelpOpen, settingsSheetOpen } from './overlay-state';
import { SearchPanel } from './search/SearchPanel';
import { closeSearch, openSearch, searchState, stepSearch } from './search/search-state';
import { KeyHelp } from './settings/KeyHelp';
import { SettingsSheet } from './settings/SettingsSheet';
import type { StageHandle } from './stage-handle';
import { useTouchGestures } from './touch/useTouchGestures';
import { usePhoneLayout } from './phone/phone-layout';
import { closePhoneOverlays, phoneModeMenuOpen, phoneSheetOpen } from './phone/sheet';

export interface ReaderAppProps {
  engine: IReaderEngine;
  rootNode: Document | ShadowRoot;
  surface: ReaderSurface;
  onClose?: () => void;
  onFilesSelected?: (files: FileList) => void;
  /** Overlay surface reveals in the same page; others go through the background worker */
  onShowOnPage?: (text: string) => void;
}

const MODE_CYCLE: readonly ReaderMode[] = ['rsvp', 'guided', 'split', 'prose'];
/** How long chrome woken by a tap stays up (renewed by touching it) */
const TOUCH_WAKE_MS = 3200;


function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export function ReaderApp(props: ReaderAppProps) {
  const { engine, rootNode, surface, onClose, onFilesSelected, onShowOnPage } = props;

  const doc = engine.doc.value;
  const settings = engine.settings.value;
  const playing = engine.playing.value;
  const mode = engine.mode.value;

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(getSystemPrefersDark);
  const [typoOpen, setTypoOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** "Continue on phone" card (extension surfaces only; the web reader is where it leads) */
  const [continueOpen, setContinueOpen] = useState(false);
  const continueAvailable = platform().kind !== 'web';
  const [fileDragActive, setFileDragActive] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ProseContextMenuRequest | null>(null);
  const [lineNav, setLineNav] = useState<LineNav | null>(null);
  /** RSVP paused with '.': stay on the word (with faint context) instead of the full text */
  const [pausedInPlace, setPausedInPlace] = useState(false);

  useEffect(() => {
    if (playing) setPausedInPlace(false);
  }, [playing]);
  useEffect(() => {
    setPausedInPlace(false);
  }, [mode, doc?.id]);
  const [pointerIdle, setPointerIdle] = useState(false);
  /** Phone portrait / landscape chrome (touch-only, phone-sized viewports), else null */
  const phoneLayout = usePhoneLayout();
  const [nearChrome, setNearChrome] = useState(false);
  /** Touch woke the chrome (a tap on it, an edge, or empty space); it fades again on its own */
  const [touchWake, setTouchWake] = useState(false);
  const touchWakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setWake = (wake: boolean) => {
    if (touchWakeTimer.current !== null) clearTimeout(touchWakeTimer.current);
    touchWakeTimer.current = null;
    setTouchWake(wake);
    if (wake) {
      touchWakeTimer.current = setTimeout(() => {
        touchWakeTimer.current = null;
        setTouchWake(false);
      }, TOUCH_WAKE_MS);
    } else {
      // Fade now, as after the mouse rested
      setPointerIdle(true);
      setNearChrome(false);
    }
  };
  useEffect(() => () => {
    if (touchWakeTimer.current !== null) clearTimeout(touchWakeTimer.current);
  }, []);
  // Phones: pausing brings the faded chrome back for a moment (there is no mouse to wake it)
  const wasPlayingRef = useRef(playing);
  useEffect(() => {
    if (wasPlayingRef.current && !playing && phoneLayout) setWake(true);
    wasPlayingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    if (!phoneLayout) closePhoneOverlays();
  }, [phoneLayout]);
  // Landscape phones fit a figure to the stage height (stages.css reads --nova-stage-h)
  const stageViewportRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = stageViewportRef.current;
    if (!el || phoneLayout !== 'landscape') return;
    const set = () => el.style.setProperty('--nova-stage-h', `${Math.round(el.clientHeight)}px`);
    set();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      el.style.removeProperty('--nova-stage-h');
    };
  }, [phoneLayout]);

  // Calm chrome: fade HUD / controls / outline while reading, wake on pointer near them
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const EDGE_TOP = 84;
    const EDGE_BOTTOM = 96;
    const EDGE_LEFT = 56;
    // Once calm, the chrome only wakes after the pointer travels WAKE_DISTANCE px,
    // so small hand jitters on the mouse don't flash the UI back in.
    const WAKE_DISTANCE = 30;
    let idle = false;
    let idleOrigin: { x: number; y: number } | null = null;
    let lastPos: { x: number; y: number } | null = null;
    const arm2 = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idle = true;
        idleOrigin = lastPos; // distance is measured from where the pointer rested
        setPointerIdle(true);
      }, 2200);
    };
    const onMove = (e: PointerEvent) => {
      // Touch wakes the chrome by tapping (ui/touch); a finger scrolling the text does not
      if (e.pointerType === 'touch') return;
      lastPos = { x: e.clientX, y: e.clientY };
      const h = window.innerHeight;
      const near = e.clientY < EDGE_TOP || e.clientY > h - EDGE_BOTTOM || e.clientX < EDGE_LEFT;
      if (idle && !near) {
        if (!idleOrigin) idleOrigin = { x: e.clientX, y: e.clientY };
        if (Math.hypot(e.clientX - idleOrigin.x, e.clientY - idleOrigin.y) < WAKE_DISTANCE) return;
      }
      idle = false;
      idleOrigin = null;
      setPointerIdle(false);
      setNearChrome(near);
      arm2();
    };
    const onLeave = () => setNearChrome(false);
    arm2();
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    return () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    setSystemPrefersDark(mq.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // Window-level file drag overlay when a document is already loaded
  useEffect(() => {
    if (!onFilesSelected || !doc || typeof window === 'undefined') {
      setFileDragActive(false);
      return;
    }

    const hasFiles = (e: DragEvent): boolean => {
      const types = e.dataTransfer?.types;
      if (!types) return false;
      return Array.from(types).includes('Files');
    };

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setFileDragActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) {
        setFileDragActive(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (hasFiles(e)) {
        e.preventDefault();
      }
      setFileDragActive(false);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [onFilesSelected, doc]);

  // Keyboard: every shortcut is an action (shared/actions.ts) resolved by the dispatcher
  const stageHandleRef = useRef<StageHandle | null>(null);
  /** The text stage's own keys stay out of the way of menus, palettes and dialogs */
  const stage = (): StageHandle | null =>
    rootNode.querySelector('.nova-context-menu, .nova-command-palette, [role="dialog"]')
      ? null
      : stageHandleRef.current;
  const withStage = (fn: (h: StageHandle) => void) => (): boolean => {
    const h = stage();
    if (!h) return false;
    fn(h);
    return true;
  };
  const changeTextSize = (dir: 1 | -1) => {
    // Only the reading text changes, never the UI; ProseStage keeps your place while it reflows.
    const s = engine.settings.value;
    const curMode = engine.mode.value;
    const rsvpVisible =
      curMode === 'split' ||
      (curMode === 'rsvp' && (engine.playing.value || !s.showProseOnPause));
    if (rsvpVisible) {
      updateSettings({ rsvpFontSize: clamp(s.rsvpFontSize + dir * 4, 24, 110) });
    } else {
      updateSettings({ proseFontSize: clamp(s.proseFontSize + dir * 1, 14, 32) });
    }
  };
  const moveCard = (delta: 1 | -1) => {
    const prompt = engine.sectionPrompt.value;
    if (!prompt || prompt.sections.length === 0) return false;
    const n = prompt.sections.length;
    engine.sectionPrompt.value = { ...prompt, selected: (prompt.selected + delta + n) % n };
    return true;
  };
  /** The card replaces the palette or menu it was opened from */
  const openContinue = () => {
    setPaletteOpen(false);
    setContextMenu(null);
    setTypoOpen(false);
    setHighlightsOpen(false);
    closeHoverCard();
    setContinueOpen(true);
  };
  const closeTopmost = (): boolean => {
    if (contextMenu) {
      setContextMenu(null);
      return true;
    }
    if (closeHoverCard()) return true;
    if (closePhoneOverlays()) return true;
    if (continueOpen) {
      setContinueOpen(false);
      return true;
    }
    if (paletteOpen) {
      setPaletteOpen(false);
      return true;
    }
    if (keyHelpOpen.value) {
      keyHelpOpen.value = false;
      return true;
    }
    if (settingsSheetOpen.value) {
      settingsSheetOpen.value = false;
      return true;
    }
    if (searchState.value.open) {
      closeSearch();
      return true;
    }
    if (engine.sectionPrompt.value) {
      engine.dismissSectionPrompt();
      return true;
    }
    if (engine.activeMediaBlock.value) {
      engine.dismissMediaCard(false);
      return true;
    }
    if (typoOpen || highlightsOpen) {
      setTypoOpen(false);
      setHighlightsOpen(false);
      return true;
    }
    if (fileDragActive) {
      setFileDragActive(false);
      return true;
    }
    if (onClose) {
      onClose();
      return true;
    }
    return false;
  };

  const handlers: Partial<Record<ActionId, ActionHandler>> = {
    'playback.toggle': () => {
      if (engine.activeMediaBlock.value) engine.dismissMediaCard(true);
      else engine.togglePause();
    },
    // Pauses in place: RSVP keeps showing the current word (with faint context)
    // instead of switching to the full text like Space does.
    'playback.toggleInPlace': () => {
      if (engine.activeMediaBlock.value) {
        engine.dismissMediaCard(true);
      } else if (engine.playing.value) {
        setPausedInPlace(true);
        engine.pause();
      } else {
        // The word is already on screen: a short beat (just past the 140 ms context
        // fade-out), counted from this keypress, then continue.
        engine.play(pausedInPlace ? { resumeHoldMs: 220 } : undefined);
      }
    },
    'speed.slower': () => engine.adjustSpeed(-engine.settings.value.wpmStep),
    'speed.faster': () => engine.adjustSpeed(engine.settings.value.wpmStep),
    'speed.toggleRamp': () => engine.toggleTargetRamp(),
    'nav.wordBack': () => engine.stepWord(-1),
    'nav.wordForward': () => engine.stepWord(1),
    'nav.paragraphBack': () => engine.stepParagraph(-1),
    'nav.paragraphForward': () => engine.stepParagraph(1),
    'reader.lineUp': withStage((h) => h.moveLine(-1, false)),
    'reader.lineDown': withStage((h) => h.moveLine(1, false)),
    'reader.paragraphBack': withStage((h) => h.moveLine(-1, true)),
    'reader.paragraphForward': withStage((h) => h.moveLine(1, true)),
    'reader.jumpToLine': withStage((h) => h.jumpToLine()),
    'nav.rewindSentence': () => engine.rewindSentence(),
    'nav.goBack': () => {
      if (engine.backStack.value.length === 0) return false;
      engine.goBack();
      return true;
    },
    'scroll.glideDown': () => {
      const h = stage();
      if (!h) return false;
      h.glide(1);
      return () => stageHandleRef.current?.glide(0);
    },
    'scroll.glideUp': () => {
      const h = stage();
      if (!h) return false;
      h.glide(-1);
      return () => stageHandleRef.current?.glide(0);
    },
    'scroll.halfPageDown': withStage((h) => h.scrollByViewport(0.5)),
    'scroll.halfPageUp': withStage((h) => h.scrollByViewport(-0.5)),
    'scroll.top': withStage((h) => h.scrollToEdge('top')),
    'scroll.bottom': withStage((h) => h.scrollToEdge('bottom')),
    'mode.cycle': () => {
      const curIdx = MODE_CYCLE.indexOf(engine.mode.value);
      engine.setMode(MODE_CYCLE[(curIdx + 1) % MODE_CYCLE.length]);
    },
    'mode.rsvp': () => engine.setMode('rsvp'),
    'mode.guided': () => engine.setMode('guided'),
    'mode.split': () => engine.setMode('split'),
    'mode.reader': () => engine.setMode('prose'),
    'text.smaller': () => changeTextSize(-1),
    'text.larger': () => changeTextSize(1),
    'toggle.citations': () => engine.toggleSkipCitations(),
    'toggle.asides': () => updateSettings({ dimAsides: !engine.settings.value.dimAsides }),
    'toggle.tts': () => engine.toggleTts(),
    'bookmark.sentence': () => void engine.bookmarkCurrentSentence(),
    'palette.open': () => {
      setTypoOpen(false);
      setHighlightsOpen(false);
      setContinueOpen(false);
      setPaletteOpen((prev) => !prev);
    },
    'search.open': () => openSearch(),
    'search.next': () => stepSearch(1),
    'search.prev': () => stepSearch(-1),
    'search.stepNext': () => stepSearch(1),
    'search.stepPrev': () => stepSearch(-1),
    'settings.open': () => {
      settingsSheetOpen.value = !settingsSheetOpen.value;
    },
    'help.keys': () => {
      keyHelpOpen.value = !keyHelpOpen.value;
    },
    'hover.show': () => toggleNearestCard(engine, stageHandleRef.current),
    'doc.continueOnPhone': () => {
      if (!continueAvailable || !engine.doc.value) return false;
      openContinue();
      return true;
    },
    'card.prev': () => moveCard(-1),
    'card.next': () => moveCard(1),
    'card.confirm': () => {
      const prompt = engine.sectionPrompt.value;
      const picked = prompt?.sections[prompt.selected];
      if (!picked) return false;
      engine.playSection(picked.id);
      return true;
    },
    'ui.close': closeTopmost,
  };

  useKeyDispatcher({
    engine,
    getScope: () => (engine.sectionPrompt.value ? 'card' : searchState.value.open ? 'search' : 'reader'),
    isModalOpen: () => paletteOpen || continueOpen || Boolean(contextMenu),
    handlers,
  });

  const resolvedTheme = resolveTheme(settings.theme, systemPrefersDark, settings.customThemeBg);
  const phoneOverlayOpen = phoneSheetOpen.value || phoneModeMenuOpen.value;
  const anyOverlayOpen =
    typoOpen || highlightsOpen || paletteOpen || continueOpen || Boolean(contextMenu) || phoneOverlayOpen;
  const calm = Boolean(doc) && !anyOverlayOpen && !nearChrome && !touchWake && (playing || pointerIdle);

  /** An action run by touch, with the same feedback as its key */
  const runAction = (id: ActionId): boolean => {
    const handler = handlers[id];
    if (!handler || handler() === false) return false;
    const def = actionDef(id);
    if (def.flash && engine.settings.value.keyFeedback) engine.signalFlash(def.flash, 'key');
    return true;
  };

  useTouchGestures({
    rootNode,
    mode,
    isPlaying: () => engine.playing.value,
    gestures: settings.touchGestures,
    blocked: paletteOpen || continueOpen || Boolean(contextMenu) || Boolean(engine.sectionPrompt.value) || phoneOverlayOpen,
    calm,
    runAction,
    setWake,
    touchedChrome: () => {
      if (touchWake) setWake(true);
    },
    cardOpen: () => Boolean(hoverCard.value),
    closeCard: () => void closeHoverCard(),
    openCardAt: (target, x, y) => openCardAt(engine, stageHandleRef.current, target, x, y),
    wordAt: (x, y) => {
      // The caret snaps to the nearest text: count it only when the word is under the finger
      const h = stageHandleRef.current;
      const tok = h?.tokenAtPoint(x, y) ?? null;
      if (!h || tok === null) return false;
      const rects = h.rangeForTokens(tok, tok)?.getClientRects() ?? [];
      const SLOP = 6;
      return Array.from(rects).some(
        (r) => x >= r.left - SLOP && x <= r.right + SLOP && y >= r.top - SLOP && y <= r.bottom + SLOP,
      );
    },
    openMenuAt: (target, x, y) => {
      const d = engine.doc.value;
      if (!d) return false;
      let tokenIndex = stageHandleRef.current?.tokenAtPoint(x, y) ?? null;
      if (tokenIndex === null) {
        const blockEl = target.closest('[data-block-id]');
        const id = blockEl ? Number(blockEl.getAttribute('data-block-id')) : NaN;
        const block = d.blocks.find((b) => b.id === id);
        if (block && 'startToken' in block) tokenIndex = block.startToken;
      }
      // The RSVP word (paused in place) or Split: the current word
      if (tokenIndex === null && target.closest('.nova-rsvp-stage')) tokenIndex = engine.currentIndex.value;
      if (tokenIndex === null) return false;
      handleContextMenuRequest({ x, y, tokenIndex, selection: null });
      return true;
    },
  });

  const shellStyle: JSX.CSSProperties & Record<string, string | number> = {
    '--nova-font-active': fontStack(settings.fontFamily),
    '--nova-font-rsvp':
      settings.rsvpFontFamily === 'same' ? 'var(--nova-font-active)' : fontStack(settings.rsvpFontFamily),
    '--nova-rsvp-size': `${settings.rsvpFontSize}px`,
    '--nova-prose-size': `${settings.proseFontSize}px`,
    '--nova-prose-measure': `${settings.proseMeasureCh}ch`,
    '--nova-prose-lh': String(settings.proseLineHeight),
    '--nova-focus-w': `${settings.focusLineWidth}px`,
    '--nova-focus-h': `${settings.focusLineHeight}px`,
  };

  if (settings.customOrpColor) {
    shellStyle['--nova-orp'] = settings.customOrpColor;
    shellStyle['--nova-focus-line'] = settings.customOrpColor;
  }

  const handleToggleTypography = () => {
    setHighlightsOpen(false);
    setTypoOpen((prev) => !prev);
  };

  const handleToggleHighlights = () => {
    setTypoOpen(false);
    setHighlightsOpen((prev) => !prev);
  };

  const handleShowOnPage = (text: string) => {
    if (onShowOnPage) {
      onShowOnPage(text);
      return;
    }
    const url = engine.doc.value?.meta.url;
    if (!url || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
    const msg: RuntimeMessage = { type: 'NOVA_SHOW_ON_PAGE', url, text };
    void chrome.runtime.sendMessage(msg).catch(() => undefined);
  };

  const handleContextMenuRequest = (req: ProseContextMenuRequest) => {
    closeHoverCard();
    setContextMenu(req);
  };

  const handleFiles = (files: FileList) => {
    setDropError(null);
    setFileDragActive(false);
    onFilesSelected?.(files);
  };

  let stageContent: JSX.Element;
  if (!doc) {
    stageContent = (
      <FileDropZone
        variant="card"
        onFilesSelected={onFilesSelected ? handleFiles : undefined}
        onError={(msg) => setDropError(msg)}
      />
    );
  } else if (mode === 'rsvp') {
    const showPauseProse = !playing && settings.showProseOnPause && !pausedInPlace;
    stageContent = showPauseProse ? (
      <ProseStage
        engine={engine}
        rootNode={rootNode}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
        handleRef={stageHandleRef}
      />
    ) : (
      <RsvpStage engine={engine} rootNode={rootNode} />
    );
  } else if (mode === 'split') {
    stageContent = <SplitStage
        engine={engine}
        rootNode={rootNode}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
        handleRef={stageHandleRef}
      />;
  } else {
    // 'guided' and 'prose' both use ProseStage
    stageContent = <ProseStage
        engine={engine}
        rootNode={rootNode}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
        handleRef={stageHandleRef}
      />;
  }

  return (
    <div
      class="nova-reader-shell"
      data-nova-theme={resolvedTheme}
      data-nova-surface={surface}
      data-nova-calm={calm ? 'true' : undefined}
      data-nova-mode={mode}
      data-nova-phone={phoneLayout ?? undefined}
      data-nova-touch={settings.touchGestures && mode !== 'prose' ? 'paced' : undefined}
      style={shellStyle}
    >
      <TopHud
        engine={engine}
        onClose={onClose}
        onOpenCommandPalette={() => {
          setTypoOpen(false);
          setHighlightsOpen(false);
          setPaletteOpen(true);
        }}
        onToggleTypography={handleToggleTypography}
        onToggleHighlights={handleToggleHighlights}
        layout={phoneLayout}
      />

      <SettingsPopover
        engine={engine}
        open={typoOpen}
        onClose={() => setTypoOpen(false)}
      />

      <HighlightsPopover
        engine={engine}
        open={highlightsOpen}
        onClose={() => setHighlightsOpen(false)}
      />

      <main class="nova-stage-viewport" ref={stageViewportRef}>
        <OutlineRail engine={engine} layout={phoneLayout} calm={calm} />
        {stageContent}

        {dropError && (
          <div class="nova-drop-error-banner" role="alert">
            <span>{dropError}</span>
            <button
              type="button"
              class="nova-drop-error-close"
              onClick={() => setDropError(null)}
              aria-label="Dismiss error"
            >
              ×
            </button>
          </div>
        )}

        {doc && onFilesSelected && fileDragActive && (
          <FileDropZone
            variant="overlay"
            onFilesSelected={handleFiles}
            onError={(msg) => {
              setFileDragActive(false);
              setDropError(msg);
            }}
          />
        )}

        <ContextMenu
          engine={engine}
          request={contextMenu}
          onClose={() => setContextMenu(null)}
          onShowOnPage={handleShowOnPage}
          onContinueOnPhone={continueAvailable ? openContinue : undefined}
        />
        <MediaInspector engine={engine} />
        <HoverCardLayer engine={engine} stageRef={stageHandleRef} />
        <SectionCard engine={engine} />
        <NudgeCue engine={engine} />
        <CompletionReward engine={engine} />
        <SearchPanel engine={engine} stageRef={stageHandleRef} />
      </main>

      <ControlBar
        engine={engine}
        lineNav={lineNav}
        layout={phoneLayout}
        currentlyDark={resolvedTheme === 'dark' || resolvedTheme === 'oled'}
        onToggleTypography={handleToggleTypography}
        onToggleHighlights={handleToggleHighlights}
        onOpenCommandPalette={() => {
          setTypoOpen(false);
          setHighlightsOpen(false);
          setPaletteOpen(true);
        }}
      />

      <CommandPalette
        engine={engine}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onContinueOnPhone={continueAvailable ? openContinue : undefined}
      />
      <ContinueCard engine={engine} open={continueOpen} onClose={() => setContinueOpen(false)} />
      <SettingsSheet engine={engine} />
      <KeyHelp engine={engine} />
      <CelebrationLayer engine={engine} />
    </div>
  );
}
