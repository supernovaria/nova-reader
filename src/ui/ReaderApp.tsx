import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { FONT_STACK_MAP, resolveTheme } from '../shared/settings';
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
import { ControlBar } from './ControlBar';
import { FileDropZone } from './FileDropZone';
import { HighlightsPopover } from './HighlightsPopover';
import { MediaInspector } from './MediaInspector';
import { OutlineRail } from './OutlineRail';
import { PreviewCard, type PreviewInfo } from './PreviewCard';
import { ProseStage } from './ProseStage';
import { RsvpStage } from './RsvpStage';
import { SplitStage } from './SplitStage';
import { TopHud } from './TopHud';
import { TypographyPopover } from './TypographyPopover';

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


function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function isEditableTarget(e: KeyboardEvent): boolean {
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  const rawTarget = (path[0] ?? e.target) as Node | null;
  if (!rawTarget || !(rawTarget instanceof Element)) return false;

  const tag = rawTarget.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }
  if ((rawTarget as HTMLElement).isContentEditable) {
    return true;
  }
  return Boolean(rawTarget.closest('[contenteditable=""], [contenteditable="true"]'));
}

function matchesBinding(eventKey: string, binding: string): boolean {
  if (!binding) return false;
  if (binding === ' ') {
    return eventKey === ' ' || eventKey === 'Spacebar';
  }
  if (binding.length === 1 && eventKey.length === 1) {
    return eventKey.toLowerCase() === binding.toLowerCase();
  }
  return eventKey === binding;
}

function stopEvent(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
  if (typeof e.stopImmediatePropagation === 'function') {
    e.stopImmediatePropagation();
  }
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
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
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
  const [nearChrome, setNearChrome] = useState(false);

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

  // Clear stale preview card on mode switch or document change
  useEffect(() => {
    setPreview(null);
  }, [doc?.id, mode]);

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

  // Keyboard Capture Controller
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const capture = surface === 'overlay';

    const onKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl + K toggles Command Palette regardless of focus target
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        stopEvent(e);
        setTypoOpen(false);
        setHighlightsOpen(false);
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (e.key === 'Escape') {
        if (contextMenu) {
          stopEvent(e);
          setContextMenu(null);
          return;
        }
        if (paletteOpen) {
          stopEvent(e);
          setPaletteOpen(false);
          return;
        }
        if (engine.activeMediaBlock.value) {
          stopEvent(e);
          engine.dismissMediaCard(false);
          return;
        }
        if (typoOpen || highlightsOpen) {
          stopEvent(e);
          setTypoOpen(false);
          setHighlightsOpen(false);
          return;
        }
        if (preview) {
          stopEvent(e);
          setPreview(null);
          return;
        }
        if (fileDragActive) {
          stopEvent(e);
          setFileDragActive(false);
          return;
        }
        if (onClose) {
          stopEvent(e);
          onClose();
          return;
        }
        return;
      }

      // Let CommandPalette / context menu handle arrow navigation, Enter, and typing when open
      if (paletteOpen || contextMenu) {
        return;
      }

      // Allow normal typing / slider interaction inside inputs and editable elements
      if (isEditableTarget(e)) {
        return;
      }

      // Do not hijack browser shortcuts with modifier keys
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const s = engine.settings.value;

      // Reader mode: ProseStage owns Up/Down (line) and Shift+Up/Down (paragraph) scrolling
      if (engine.mode.value === 'prose' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        return;
      }

      if (matchesBinding(e.key, s.keyPause)) {
        stopEvent(e);
        if (engine.activeMediaBlock.value) {
          engine.dismissMediaCard(true);
        } else {
          engine.togglePause();
        }
        return;
      }

      if (matchesBinding(e.key, s.keySlower)) {
        stopEvent(e);
        engine.adjustSpeed(-s.wpmStep);
        return;
      }

      if (matchesBinding(e.key, s.keyFaster)) {
        stopEvent(e);
        engine.adjustSpeed(s.wpmStep);
        return;
      }

      if (matchesBinding(e.key, s.keyWordBack)) {
        stopEvent(e);
        engine.stepWord(-1);
        return;
      }

      if (matchesBinding(e.key, s.keyWordForward)) {
        stopEvent(e);
        engine.stepWord(1);
        return;
      }

      if (matchesBinding(e.key, s.keyParagraphBack)) {
        stopEvent(e);
        engine.stepParagraph(-1);
        return;
      }

      if (matchesBinding(e.key, s.keyParagraphForward)) {
        stopEvent(e);
        engine.stepParagraph(1);
        return;
      }

      if (matchesBinding(e.key, s.keyRewindSentence)) {
        stopEvent(e);
        engine.rewindSentence();
        return;
      }

      if (matchesBinding(e.key, s.keyToggleMode)) {
        stopEvent(e);
        const curIdx = MODE_CYCLE.indexOf(engine.mode.value);
        const nextMode = MODE_CYCLE[(curIdx + 1) % MODE_CYCLE.length];
        engine.setMode(nextMode);
        return;
      }

      if (matchesBinding(e.key, s.keyBookmark)) {
        stopEvent(e);
        void engine.bookmarkCurrentSentence();
        return;
      }

      if (matchesBinding(e.key, s.keyToggleTts)) {
        stopEvent(e);
        engine.toggleTts();
        return;
      }

      if (matchesBinding(e.key, s.keyToggleTargetRamp)) {
        stopEvent(e);
        engine.toggleTargetRamp();
        return;
      }

      if (matchesBinding(e.key, s.keyToggleCitations)) {
        stopEvent(e);
        engine.toggleSkipCitations();
        return;
      }

      // 1-4 switch mode, in bottom-bar order: RSVP, Guided, Split, Reader
      const modeByDigit: Record<string, ReaderMode> = { '1': 'rsvp', '2': 'guided', '3': 'split', '4': 'prose' };
      if (modeByDigit[e.key]) {
        stopEvent(e);
        engine.setMode(modeByDigit[e.key]);
        return;
      }

      // Alternate keys: ',' slower, '.' play / pause, '/' faster
      if (e.key === ',' || e.key === '/') {
        stopEvent(e);
        engine.adjustSpeed(e.key === '/' ? s.wpmStep : -s.wpmStep);
        return;
      }
      // '.' pauses in place: RSVP keeps showing the current word (with faint context)
      // instead of switching to the full text like Space does.
      if (e.key === '.') {
        stopEvent(e);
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
        return;
      }

      // Text size: '-' / '=' (no modifiers) and '[' / ']'. Only the reading text
      // changes, never the UI; ProseStage keeps your place while it reflows.
      if (e.key === '[' || e.key === ']' || e.key === '-' || e.key === '=') {
        stopEvent(e);
        const dir = e.key === '[' || e.key === '-' ? -1 : 1;
        const curMode = engine.mode.value;
        const isPlaying = engine.playing.value;
        const rsvpVisible =
          curMode === 'split' ||
          (curMode === 'rsvp' && (isPlaying || !s.showProseOnPause));

        if (rsvpVisible) {
          updateSettings({ rsvpFontSize: clamp(s.rsvpFontSize + dir * 4, 24, 110) });
        } else {
          updateSettings({ proseFontSize: clamp(s.proseFontSize + dir * 1, 14, 32) });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture });
    return () => window.removeEventListener('keydown', onKeyDown, { capture });
  }, [surface, engine, paletteOpen, typoOpen, highlightsOpen, preview, fileDragActive, onClose, contextMenu]);

  const resolvedTheme = resolveTheme(settings.theme, systemPrefersDark);
  const anyOverlayOpen = typoOpen || highlightsOpen || paletteOpen || Boolean(contextMenu);
  const calm = Boolean(doc) && !anyOverlayOpen && !nearChrome && (playing || pointerIdle);

  const shellStyle: JSX.CSSProperties & Record<string, string | number> = {
    '--nova-font-active': FONT_STACK_MAP[settings.fontFamily] ?? FONT_STACK_MAP.atkinson,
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
    setPreview(null);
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
        onShowPreview={setPreview}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
      />
    ) : (
      <RsvpStage engine={engine} rootNode={rootNode} />
    );
  } else if (mode === 'split') {
    stageContent = <SplitStage
        engine={engine}
        rootNode={rootNode}
        onShowPreview={setPreview}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
      />;
  } else {
    // 'guided' and 'prose' both use ProseStage
    stageContent = <ProseStage
        engine={engine}
        rootNode={rootNode}
        onShowPreview={setPreview}
        onContextMenuRequest={handleContextMenuRequest}
        onLineNavChange={setLineNav}
      />;
  }

  return (
    <div
      class="nova-reader-shell"
      data-nova-theme={resolvedTheme}
      data-nova-surface={surface}
      data-nova-calm={calm ? 'true' : undefined}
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
      />

      <TypographyPopover
        engine={engine}
        open={typoOpen}
        onClose={() => setTypoOpen(false)}
      />

      <HighlightsPopover
        engine={engine}
        open={highlightsOpen}
        onClose={() => setHighlightsOpen(false)}
      />

      <main class="nova-stage-viewport">
        <OutlineRail engine={engine} />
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

        <PreviewCard info={preview} onClose={() => setPreview(null)} />
        <ContextMenu
          engine={engine}
          request={contextMenu}
          onClose={() => setContextMenu(null)}
          onShowOnPage={handleShowOnPage}
        />
        <MediaInspector engine={engine} />
      </main>

      <ControlBar
        engine={engine}
        lineNav={lineNav}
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
      />
    </div>
  );
}
