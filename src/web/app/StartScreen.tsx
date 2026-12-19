/**
 * The web start screen. Variant D ("pick up where you left off") when there is something
 * to continue; variant A (the paste box centred) when the library is empty. Purely
 * presentational: WebApp loads the data and handles the actions, so another variant can be
 * swapped in by writing a component with the same props.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ReaderMode, ReadingSession } from '../../shared/types';
import { descriptorFor } from '../../shared/setting-descriptors';
import type { NovaSettings } from '../../shared/settings';
import { Stepper, Switch } from '../../ui/settings/controls';
import { MODE_LABELS } from '../../ui/settings/KeymapEditor';
import { THEMES } from '../../ui/settings/SimplePanel';
import { formatLeft, sourceLabel, type LeadInfo } from './library';
import { ACCEPTED_FILES } from './accepted-files';

export interface StartItem {
  session: ReadingSession;
  progress: number;
  leftMs: number;
}

export interface StartError {
  title: string;
  detail?: string;
  /** "direct: HTTP 403" … one line per route tried */
  attempts?: string[];
  /** Offer "Paste the text instead" */
  pasteInstead?: boolean;
}

export interface StartScreenProps {
  version: string;
  lead: (StartItem & { info: LeadInfo | null }) | null;
  others: StartItem[];
  busy: string | null;
  error: StartError | null;
  stats: { today: number; week: number; wpm: number };
  onSubmit: (text: string) => void;
  onFiles: (files: File[]) => void;
  onOpen: (session: ReadingSession, mode?: ReaderMode) => void;
  onDelete: (docId: string) => void;
  onShowStats: () => void;
  /** The gear: the Reading panel (or All settings, when "Always open these" is on) */
  onShowSettings: () => void;
  /** The ⌘ button: the start screen's command list (also Ctrl+K) */
  onShowCommands?: () => void;
  /** The command list's label with its key, e.g. "Commands (Ctrl+K)" */
  commandsLabel?: string;
  onDismissError: () => void;
  /** Quick settings shown on the start screen (speed, hide citations, theme), as in the extension popup */
  quick?: Pick<NovaSettings, 'wpm' | 'wpmStep' | 'skipCitations' | 'theme'>;
  onQuickChange?: (patch: Partial<NovaSettings>) => void;
}

const PLACEHOLDER = 'Paste a link, plain text or Markdown';
const PASTE_TEXT_PLACEHOLDER = 'Paste the article text here (Markdown works too)';
const FORMATS = 'HTML, Markdown, TXT, PDF, EPUB';
const fmt = (n: number) => n.toLocaleString();

export const Icons = {
  stats: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <path d="M5 20V11M12 20V5M19 20v-6" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  ),
  file: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  ),
  play: (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M7 4.5v15l12-7.5z" />
    </svg>
  ),
  cmd: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z" />
    </svg>
  ),
  x: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" width="14" height="14">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  ),
};

function Bar(props: { progress: number }) {
  const pct = Math.round(props.progress * 100);
  return (
    <div class={`nw-bar${pct >= 100 ? ' nw-done' : ''}`} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

function Left(props: { item: StartItem }) {
  const done = props.item.progress >= 1;
  return <span class={`nw-left${done ? ' nw-fin' : ''}`}>{done ? 'Finished' : formatLeft(props.item.leftMs)}</span>;
}

/** Open file + the hidden input */
function FileButton(props: { onFiles: (files: File[]) => void; compact?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" class={`nw-btn${props.compact ? ' nw-ghost' : ''}`} title={`Open a file (${FORMATS})`} onClick={() => ref.current?.click()}>
        {Icons.file}
        <span class={props.compact ? 'nw-dt' : undefined}>Open file</span>
      </button>
      <input
        ref={ref}
        type="file"
        accept={ACCEPTED_FILES}
        hidden
        data-testid="nw-file"
        onChange={(e) => {
          const input = e.currentTarget;
          const files = input.files ? [...input.files] : [];
          input.value = '';
          if (files.length) props.onFiles(files);
        }}
      />
    </>
  );
}

function TopIcons(props: Pick<StartScreenProps, 'onShowStats' | 'onShowSettings' | 'onShowCommands' | 'commandsLabel'>) {
  const cmdLabel = props.commandsLabel ?? 'Commands';
  return (
    <nav>
      {props.onShowCommands ? (
        <button type="button" class="nw-ib" title={cmdLabel} aria-label="Commands" onClick={props.onShowCommands}>
          {Icons.cmd}
        </button>
      ) : null}
      <button type="button" class="nw-ib" title="Reading stats" aria-label="Reading stats" onClick={props.onShowStats}>
        {Icons.stats}
      </button>
      <button type="button" class="nw-ib" title="Reading settings" aria-label="Settings" onClick={props.onShowSettings}>
        {Icons.gear}
      </button>
    </nav>
  );
}

function Status(props: { busy: string | null; error: StartError | null; onPasteInstead: () => void; onDismiss: () => void }) {
  if (props.busy) {
    return (
      <p class="nw-status" role="status">
        {props.busy}
      </p>
    );
  }
  const e = props.error;
  if (!e) return null;
  return (
    <div class="nw-err" role="alert">
      <b>{e.title}</b>
      {e.detail ? <p>{e.detail}</p> : null}
      {e.attempts?.length ? (
        <ul>
          {e.attempts.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
      <div class="nw-err-act">
        {e.pasteInstead ? (
          <button type="button" class="nw-btn nw-pri" onClick={props.onPasteInstead}>
            Paste the text instead
          </button>
        ) : null}
        <button type="button" class="nw-btn nw-ghost" onClick={props.onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

const WPM_RANGE = (() => {
  const c = descriptorFor('wpm')?.control;
  return c && (c.type === 'slider' || c.type === 'number') ? { min: c.min, max: c.max, step: c.step } : { min: 100, max: 1500, step: 10 };
})();

/** Speed, Hide citations and the theme, the popup's quick settings, in one quiet row */
function QuickSettings(props: Pick<StartScreenProps, 'quick' | 'onQuickChange'>) {
  const q = props.quick;
  const change = props.onQuickChange;
  if (!q || !change) return null;
  return (
    <div class="nw-quick" role="group" aria-label="Quick settings">
      <span class="nw-quick-item">
        <span>Speed</span>
        <Stepper
          value={q.wpm}
          min={WPM_RANGE.min}
          max={WPM_RANGE.max}
          step={Math.max(WPM_RANGE.step, q.wpmStep)}
          unit="wpm"
          label="speed"
          onChange={(v) => change({ wpm: v })}
        />
      </span>
      <span class="nw-quick-item">
        <span>Hide citations</span>
        <Switch checked={q.skipCitations} label="Hide citations" onChange={(v) => change({ skipCitations: v })} />
      </span>
      <span class="nw-quick-item">
        <span>Theme</span>
        <span class="nova-simple-swatches" role="radiogroup" aria-label="Theme">
          {THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="radio"
              class="nova-simple-swatch"
              data-t={t.id}
              title={t.label}
              aria-label={t.label}
              aria-checked={q.theme === t.id}
              onClick={() => change({ theme: t.id })}
            />
          ))}
        </span>
      </span>
    </div>
  );
}

function usePasteField(props: Pick<StartScreenProps, 'onSubmit' | 'onDismissError'>) {
  const [value, setValue] = useState('');
  const [placeholder, setPlaceholder] = useState(PLACEHOLDER);
  const [forceExpand, setForceExpand] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const submit = () => {
    if (value.trim()) props.onSubmit(value);
  };
  const onKeyDown = (e: KeyboardEvent, multiline: boolean) => {
    if (e.key !== 'Enter') return;
    // Ctrl/Cmd+Enter always reads; plain Enter reads while the field is one line
    if (e.ctrlKey || e.metaKey || (!multiline && !e.shiftKey)) {
      e.preventDefault();
      submit();
    }
  };
  const pasteInstead = () => {
    props.onDismissError();
    setValue('');
    setPlaceholder(PASTE_TEXT_PLACEHOLDER);
    setForceExpand(true);
    requestAnimationFrame(() => ref.current?.focus());
  };
  return { value, setValue, placeholder, forceExpand, ref, submit, onKeyDown, pasteInstead };
}

/** Variant A: nothing read yet, the paste box is the page */
function EmptyStart(props: StartScreenProps) {
  const f = usePasteField(props);
  return (
    <>
      <div class="nw-top">
        <TopIcons {...props} />
      </div>
      <main class="nw-a">
        <h1 class="nw-brand">
          <NovaMark />
          Nova Reader
        </h1>
        <textarea
          ref={f.ref}
          class="nw-ta"
          placeholder={f.placeholder}
          aria-label="Paste a link or text"
          value={f.value}
          onInput={(e) => f.setValue(e.currentTarget.value)}
          onKeyDown={(e) => f.onKeyDown(e, true)}
          autoFocus
        />
        <div class="nw-act">
          <FileButton onFiles={props.onFiles} />
          <span class="nw-hint">or drop {FORMATS} anywhere</span>
          <button type="button" class="nw-btn nw-pri" disabled={!f.value.trim() || !!props.busy} onClick={f.submit}>
            Read <kbd class="nw-dt">Ctrl+Enter</kbd>
          </button>
        </div>
        <QuickSettings quick={props.quick} onQuickChange={props.onQuickChange} />
        <Status busy={props.busy} error={props.error} onPasteInstead={f.pasteInstead} onDismiss={props.onDismissError} />
      </main>
      <footer class="nw-foot" style={{ justifyContent: 'center' }}>
        <span class="nw-ver">v{props.version}</span>
      </footer>
    </>
  );
}

function OtherRow(props: { item: StartItem; onOpen: StartScreenProps['onOpen']; onDelete: StartScreenProps['onDelete'] }) {
  const [confirming, setConfirming] = useState(false);
  const s = props.item.session;
  return (
    <div class="nw-ar">
      <button type="button" class="nw-ar-title" onClick={() => props.onOpen(s)} title={s.title}>
        <span class="nw-t1">{s.title}</span>
        <span class="nw-src">{sourceLabel(s)}</span>
      </button>
      {confirming ? (
        <span class="nw-confirm">
          Remove from this browser?
          <button type="button" class="nw-btn nw-pri" onClick={() => props.onDelete(s.docId)}>
            Remove
          </button>
          <button type="button" class="nw-btn nw-ghost" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </span>
      ) : (
        <>
          <Bar progress={props.item.progress} />
          <Left item={props.item} />
          <button type="button" class="nw-ib nw-del" title="Remove from library" aria-label={`Remove ${s.title}`} onClick={() => setConfirming(true)}>
            {Icons.x}
          </button>
        </>
      )}
    </div>
  );
}

const OTHERS_SHOWN = 3;

/** The lead document's remove button and its inline confirm */
function LeadRemove(props: { docId: string; title: string; onDelete: StartScreenProps['onDelete'] }) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <span class="nw-confirm" style={{ flex: 'none' }}>
      Remove from this browser?
      <button type="button" class="nw-btn nw-pri" onClick={() => props.onDelete(props.docId)}>
        Remove
      </button>
      <button type="button" class="nw-btn nw-ghost" onClick={() => setConfirm(false)}>
        Keep
      </button>
    </span>
  ) : (
    <button type="button" class="nw-ib nw-del" title="Remove from library" aria-label={`Remove ${props.title}`} onClick={() => setConfirm(true)}>
      {Icons.x}
    </button>
  );
}

/** Variant D: the last document leads */
function ResumeStart(props: StartScreenProps & { lead: NonNullable<StartScreenProps['lead']> }) {
  const f = usePasteField(props);
  const [showAll, setShowAll] = useState(false);
  const { lead } = props;
  const s = lead.session;
  const info = lead.info;
  const expanded = f.forceExpand || f.value.includes('\n') || f.value.length > 120;
  const mode = s.mode ?? 'prose';
  const alt: ReaderMode = mode === 'prose' ? 'guided' : 'prose';
  const others = showAll ? props.others : props.others.slice(0, OTHERS_SHOWN);
  const pct = Math.round(lead.progress * 100);

  useEffect(() => {
    if (expanded) f.ref.current?.focus();
  }, [expanded]);

  return (
    <>
      <div class="nw-top">
        <div class="nw-brand">
          <NovaMark />
          Nova Reader
        </div>
        <TopIcons {...props} />
      </div>
      <main class="nw-col">
        <section class="nw-cont" aria-label="Continue reading">
          <p class="nw-lbl nw-cont-lbl">
            <span>
              Continue · {sourceLabel(s)}
              {info?.section ? ` · ${info.section}` : ''}
            </span>
            {/* Keyed per document: removing the lead must not leave the confirm open on the next one */}
            <LeadRemove key={s.docId} docId={s.docId} title={s.title} onDelete={props.onDelete} />
          </p>
          <h2>{s.title}</h2>
          {info && info.word ? (
            <p class="nw-line">
              {info.clippedStart ? <span class="nw-fade">… </span> : null}
              {info.before}
              <span class="nw-pill">{info.word}</span>
              {info.after}
              {info.clippedEnd ? <span class="nw-fade"> …</span> : null}
            </p>
          ) : null}
          <div class="nw-prog">
            <Bar progress={lead.progress} />
            {info?.backMatterAt !== undefined ? <span class="nw-tk" style={{ left: `${info.backMatterAt * 100}%` }} /> : null}
          </div>
          <div class="nw-pr">
            <span>
              {pct}% · {lead.progress >= 1 ? 'Finished' : formatLeft(lead.leftMs)}
            </span>
            {info?.backMatterAt !== undefined ? (
              <span class="nw-dt">
                {info.backMatterTitle} from {Math.round(info.backMatterAt * 100)}%
              </span>
            ) : null}
          </div>
          <div class="nw-go">
            <button type="button" class="nw-play" onClick={() => props.onOpen(s, mode)}>
              {Icons.play}
              Continue in {MODE_LABELS[mode]}
            </button>
            <button type="button" class="nw-btn nw-alt" onClick={() => props.onOpen(s, alt)}>
              {MODE_LABELS[alt]}
            </button>
          </div>
          <QuickSettings quick={props.quick} onQuickChange={props.onQuickChange} />
        </section>

        <div class={`nw-one${expanded ? ' nw-expanded' : ''}`}>
          <textarea
            ref={f.ref}
            rows={1}
            placeholder={f.placeholder}
            aria-label="Paste a link or text"
            value={f.value}
            onInput={(e) => f.setValue(e.currentTarget.value)}
            onKeyDown={(e) => f.onKeyDown(e, expanded)}
          />
          <div class="nw-one-act">
            {expanded ? <span class="nw-hint nw-dt">Ctrl+Enter reads it</span> : null}
            <FileButton onFiles={props.onFiles} compact />
            {f.value.trim() ? (
              <button type="button" class="nw-btn nw-pri" disabled={!!props.busy} onClick={f.submit}>
                Read
              </button>
            ) : null}
          </div>
        </div>
        <Status busy={props.busy} error={props.error} onPasteInstead={f.pasteInstead} onDismiss={props.onDismissError} />

        {props.others.length > 0 ? (
          <section class="nw-also" aria-label="Also reading">
            <p class="nw-lbl">
              <span>Also reading</span>
              {props.others.length > OTHERS_SHOWN ? (
                <button type="button" class="nw-link" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Fewer' : `All ${props.others.length + 1}`}
                </button>
              ) : null}
            </p>
            {others.map((item) => (
              <OtherRow key={item.session.docId} item={item} onOpen={props.onOpen} onDelete={props.onDelete} />
            ))}
          </section>
        ) : null}
      </main>
      <footer class="nw-foot">
        <span>
          Today {fmt(props.stats.today)} {props.stats.today === 1 ? 'word' : 'words'} · Week {fmt(props.stats.week)}
          {props.stats.wpm > 0 ? ` · ${fmt(props.stats.wpm)} wpm` : ''} ·{' '}
          <button type="button" class="nw-link" onClick={props.onShowStats}>
            Stats
          </button>
        </span>
        <span>
          <span class="nw-ver">v{props.version}</span>
          <span class="nw-dt"> · drop a file anywhere to read it</span>
        </span>
      </footer>
    </>
  );
}

export function StartScreen(props: StartScreenProps) {
  return props.lead ? <ResumeStart {...props} lead={props.lead} /> : <EmptyStart {...props} />;
}

/** The app logo (same as the extension and home-screen icon): red rounded square, white bar */
function NovaMark() {
  return (
    <svg class="nw-dot" viewBox="0 0 512 512" aria-hidden="true">
      <rect width="512" height="512" rx="112" fill="#e63946" />
      <rect x="158" y="113" width="25" height="286" fill="#fff" />
    </svg>
  );
}
