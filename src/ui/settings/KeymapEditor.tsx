/**
 * Keyboard editor (round B, 15B): one row per action, filtered by mode tabs. Several
 * keys per action; record, remove, reset. A key used by two actions in the same mode
 * (and the same scope) is flagged on both rows; it is a warning, never a block.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ACTION_GROUP_LABELS, ACTIONS, actionDef, actionOnPlatform, type ActionDef, type ActionId } from '../../shared/actions';
import { platform } from '../../platform';
import {
  eventToChord,
  findConflicts,
  formatKey,
  keysFor,
  MAX_KEYS_PER_ACTION,
  normalizeBinding,
  SEQUENCE_TIMEOUT_MS,
  type KeyConflict,
  type Keymap,
} from '../../shared/keymap';
import type { ReaderMode } from '../../shared/types';
import { Highlighted } from './SettingControl';
import { startKeyRecording, stopKeyRecording, type KeyRecorder } from './settings-ui-state';

export const MODE_LABELS: Record<ReaderMode, string> = {
  rsvp: 'RSVP',
  guided: 'Guided',
  split: 'Split',
  prose: 'Reader',
};
export const ALL_MODES: readonly ReaderMode[] = ['rsvp', 'guided', 'split', 'prose'];

export function modesLabel(def: ActionDef): string {
  const scope = def.scope === 'card' ? 'when a card is open' : def.scope === 'search' ? 'while searching' : '';
  const modes = def.modes === 'all' ? '' : def.modes.map((m) => MODE_LABELS[m]).join(', ');
  return [modes, scope].filter(Boolean).join(' · ');
}

/** Settings search also finds shortcuts by action name, mode or key */
export function actionMatches(def: ActionDef, keymap: Keymap, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${def.label} ${modesLabel(def)} ${keysFor(def.id, keymap).map((k) => formatKey(k)).join(' ')} keyboard shortcut`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

function appliesIn(def: ActionDef, mode: ReaderMode): boolean {
  return def.modes === 'all' || def.modes.includes(mode);
}

/** "Also Bookmark sentence (RSVP, Guided)" for each conflict this action takes part in */
export function conflictNotes(id: ActionId, conflicts: readonly KeyConflict[], mode: ReaderMode | 'all'): string[] {
  const notes: string[] = [];
  for (const c of conflicts) {
    if (!c.actions.includes(id)) continue;
    const modes = mode === 'all' ? c.modes : c.modes.filter((m) => m === mode);
    if (modes.length === 0) continue;
    const others = c.actions.filter((a) => a !== id).map((a) => actionDef(a).label);
    const where = modes.length === ALL_MODES.length ? 'every mode' : modes.map((m) => MODE_LABELS[m]).join(', ');
    notes.push(`${formatKey(c.key)} is also ${others.join(', ')} in ${where}`);
  }
  return notes;
}

export interface KeymapEditorProps {
  keymap: Keymap;
  /** null: back to the default keys; [] unbinds */
  onSetKeys: (id: ActionId, keys: string[] | null) => void;
  onResetAll: () => void;
  query?: string;
}

export function KeymapEditor(props: KeymapEditorProps) {
  const { keymap, onSetKeys } = props;
  const query = (props.query ?? '').trim().toLowerCase();
  const [tab, setTab] = useState<ReaderMode | 'all'>('all');
  const [recording, setRecording] = useState<ActionId | null>(null);
  const conflicts = useMemo(() => findConflicts(keymap), [keymap]);
  const keymapRef = useRef(keymap);
  keymapRef.current = keymap;
  const onSetKeysRef = useRef(onSetKeys);
  onSetKeysRef.current = onSetKeys;
  const active = useRef<{ recorder: KeyRecorder; timer: ReturnType<typeof setTimeout> | null } | null>(null);

  const endRecording = () => {
    const cur = active.current;
    active.current = null;
    if (!cur) return;
    if (cur.timer) clearTimeout(cur.timer);
    stopKeyRecording(cur.recorder);
  };

  /**
   * The next key press is added to the action. For a moment after it (the sequence
   * timeout) a second key press turns it into a two-key sequence such as "g g".
   */
  const startRecording = (id: ActionId) => {
    endRecording();
    const base = keysFor(id, keymapRef.current);
    let first: { chord: string; at: number } | null = null;
    const finish = () => {
      if (active.current?.recorder === recorder) endRecording();
      setRecording((r) => (r === id ? null : r));
    };
    const recorder: KeyRecorder = {
      onKey: (e) => {
        const chord = eventToChord(e);
        if (!chord) return; // a bare modifier: wait for the key
        if (!first) {
          if (e.key === 'Escape') {
            finish();
            return;
          }
          first = { chord, at: Date.now() };
          onSetKeysRef.current(id, [...base.filter((k) => normalizeBinding(k) !== chord), chord].slice(0, MAX_KEYS_PER_ACTION));
          setRecording((r) => (r === id ? null : r));
          if (active.current) active.current.timer = setTimeout(finish, SEQUENCE_TIMEOUT_MS);
          return;
        }
        if (Date.now() - first.at <= SEQUENCE_TIMEOUT_MS && e.key !== 'Escape') {
          const seq = `${first.chord} ${chord}`;
          onSetKeysRef.current(id, [...base.filter((k) => normalizeBinding(k) !== seq), seq].slice(0, MAX_KEYS_PER_ACTION));
        }
        finish();
      },
    };
    active.current = { recorder, timer: null };
    startKeyRecording(recorder);
    setRecording(id);
  };

  useEffect(() => endRecording, []);

  const kind = platform().kind;
  const rows = ACTIONS.filter((a) => actionOnPlatform(a, kind) && (tab === 'all' ? true : appliesIn(a, tab))).filter((a) =>
    actionMatches(a, keymap, query),
  );
  const conflictCount = conflicts.filter((c) => tab === 'all' || c.modes.includes(tab)).length;

  const groups: { label: string; items: ActionDef[] }[] = [];
  for (const a of rows) {
    const label = ACTION_GROUP_LABELS[a.group];
    const g = groups.find((x) => x.label === label);
    if (g) g.items.push(a);
    else groups.push({ label, items: [a] });
  }

  return (
    <div class="nova-keyed">
      <div class="nova-keyed-bar">
        <span class="nova-set-seg" role="radiogroup" aria-label="Show keys for">
          {(['all', ...ALL_MODES] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={tab === m} onClick={() => setTab(m)}>
              {m === 'all' ? 'All' : MODE_LABELS[m]}
            </button>
          ))}
        </span>
        <span class={`nova-keyed-sum${conflictCount ? ' has-conflict' : ''}`} role="status">
          {conflictCount === 0 ? 'No clashes' : conflictCount === 1 ? '1 key used twice' : `${conflictCount} keys used twice`}
        </span>
        {Object.keys(keymap).length > 0 && (
          <button type="button" class="nova-set-link" onClick={props.onResetAll}>
            Reset all
          </button>
        )}
      </div>
      {groups.length === 0 && <div class="nova-set-empty">No shortcut matches.</div>}
      {groups.map((g) => (
        <div key={g.label} class="nova-keyed-group">
          <div class="nova-keyed-cat">{g.label}</div>
          {g.items.map((a) => {
            const keys = keysFor(a.id, keymap);
            const notes = conflictNotes(a.id, conflicts, tab);
            const clashKeys = new Set(
              conflicts.filter((c) => c.actions.includes(a.id)).map((c) => c.key),
            );
            const isRec = recording === a.id;
            const changed = !a.fixed && keymap[a.id] !== undefined;
            return (
              <div key={a.id} class={`nova-keyed-row${notes.length ? ' is-conflict' : ''}`} data-action={a.id}>
                <div class="nova-keyed-name">
                  <Highlighted text={a.label} query={query} />
                  {modesLabel(a) && <small>{modesLabel(a)}</small>}
                </div>
                <div class="nova-keyed-keys">
                  {keys.map((k) => (
                    <span key={k} class={`nova-keyed-chip${a.fixed ? ' is-fixed' : ''}${clashKeys.has(normalizeBinding(k)) ? ' is-clash' : ''}`}>
                      <span>{formatKey(k)}</span>
                      {!a.fixed && (
                        <button
                          type="button"
                          aria-label={`Remove ${formatKey(k)} from ${a.label}`}
                          onClick={() => onSetKeys(a.id, keys.filter((x) => x !== k))}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                  {!a.fixed && keys.length < MAX_KEYS_PER_ACTION && (
                    <button
                      type="button"
                      class={`nova-keyed-add${isRec ? ' is-rec' : ''}`}
                      aria-label={isRec ? 'Press a key' : `Add a key for ${a.label}`}
                      onClick={() => {
                        if (isRec) {
                          endRecording();
                          setRecording(null);
                        } else {
                          startRecording(a.id);
                        }
                      }}
                    >
                      {isRec ? 'Press a key…' : '+'}
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  class={`nova-set-reset${changed ? ' is-shown' : ''}`}
                  title="Default keys"
                  aria-label={`Reset keys for ${a.label}`}
                  tabIndex={changed ? 0 : -1}
                  onClick={() => onSetKeys(a.id, null)}
                >
                  ↺
                </button>
                {notes.map((n) => (
                  <div key={n} class="nova-keyed-warn">
                    {n}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
