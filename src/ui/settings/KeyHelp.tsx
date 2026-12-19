/**
 * The `?` table (round B, 16B): every action with a column per mode, generated from
 * the live bindings. The column of the current mode is in focus; clicking another
 * mode's heading moves the focus. In the focused column, what works in that mode is
 * shown in the accent colour and the rest is muted.
 */
import { useRef, useState } from 'preact/hooks';
import { ACTION_GROUP_LABELS, ACTIONS, actionOnPlatform, type ActionDef } from '../../shared/actions';
import { platform } from '../../platform';
import { formatKey, keysFor, type Keymap } from '../../shared/keymap';
import type { IReaderEngine, ReaderMode } from '../../shared/types';
import { keymapSignal } from '../../storage/settings-store';
import { keyHelpOpen } from '../overlay-state';
import { ALL_MODES, MODE_LABELS } from './KeymapEditor';
import { openAllSettings } from './settings-ui-state';

export interface KeyHelpRow {
  label: string;
  note: string;
  /** null: the same action (and keys) in every mode */
  perMode: Record<ReaderMode, ActionDef | null> | null;
  all: ActionDef | null;
}

/** Actions grouped, with actions that share a label (paragraph in Reader vs paced) merged */
export function keyHelpRows(): { group: string; rows: KeyHelpRow[] }[] {
  const out: { group: string; rows: KeyHelpRow[] }[] = [];
  const kind = platform().kind;
  for (const a of ACTIONS) {
    if (!actionOnPlatform(a, kind)) continue;
    const group = ACTION_GROUP_LABELS[a.group];
    let g = out.find((x) => x.group === group);
    if (!g) {
      g = { group, rows: [] };
      out.push(g);
    }
    const note = a.scope === 'card' ? 'card open' : a.scope === 'search' ? 'in search' : '';
    if (a.modes === 'all') {
      g.rows.push({ label: a.label, note, perMode: null, all: a });
      continue;
    }
    let row = g.rows.find((r) => r.label === a.label && r.perMode && r.note === note);
    if (!row) {
      row = { label: a.label, note, perMode: { rsvp: null, guided: null, split: null, prose: null }, all: null };
      g.rows.push(row);
    }
    for (const m of a.modes) row.perMode![m] = a;
  }
  return out;
}

function Keys(props: { def: ActionDef; keymap: Keymap }) {
  const keys = keysFor(props.def.id, props.keymap);
  if (keys.length === 0) return <span class="nova-keyhelp-none">not set</span>;
  return (
    <span class="nova-keyhelp-keys">
      {keys.map((k) => (
        <kbd key={k} class="nova-set-kbd">
          {formatKey(k)}
        </kbd>
      ))}
    </span>
  );
}

export function KeyHelpTable(props: { mode: ReaderMode; keymap: Keymap; onEdit?: () => void; onClose?: () => void }) {
  const [focus, setFocus] = useState<ReaderMode>(props.mode);
  // A mode change while open moves the focus with it
  const lastMode = useRef(props.mode);
  if (lastMode.current !== props.mode) {
    lastMode.current = props.mode;
    if (focus !== props.mode) setFocus(props.mode);
  }
  const groups = keyHelpRows();

  return (
    <section class="nova-keyhelp" role="dialog" aria-label="Keyboard shortcuts">
      <header class="nova-keyhelp-head">
        <h3>Keyboard shortcuts</h3>
        <span class="nova-keyhelp-hint">Click a mode to see what works there</span>
        {props.onEdit && (
          <button type="button" class="nova-set-link" onClick={props.onEdit}>
            Change shortcuts
          </button>
        )}
        {props.onClose && (
          <button type="button" class="nova-set-close" aria-label="Close" onClick={props.onClose}>
            ×
          </button>
        )}
      </header>
      <div class="nova-keyhelp-body">
        <table>
          <thead>
            <tr>
              <th scope="col">Action</th>
              {ALL_MODES.map((m) => (
                <th key={m} scope="col" class={m === focus ? 'is-focus' : ''}>
                  <button type="button" aria-pressed={m === focus} onClick={() => setFocus(m)}>
                    {MODE_LABELS[m]}
                    {m === props.mode ? <small> · now</small> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => [
              <tr key={`g-${g.group}`} class="nova-keyhelp-cat">
                <td colSpan={5}>{g.group}</td>
              </tr>,
              ...g.rows.map((r) => (
                <tr key={`${g.group}-${r.label}-${r.note}`}>
                  <td class={r.all || r.perMode?.[focus] ? 'nova-keyhelp-action is-applies' : 'nova-keyhelp-action'}>
                    {r.label}
                    {r.note && <small>{r.note}</small>}
                  </td>
                  {r.all ? (
                    <td colSpan={4} class="nova-keyhelp-all">
                      <Keys def={r.all} keymap={props.keymap} />
                    </td>
                  ) : (
                    ALL_MODES.map((m) => {
                      const def = r.perMode![m];
                      const cls = m === focus ? 'is-focus' : '';
                      return (
                        <td key={m} class={cls}>
                          {def ? <Keys def={def} keymap={props.keymap} /> : <span class="nova-keyhelp-none">–</span>}
                        </td>
                      );
                    })
                  )}
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export interface KeyHelpProps {
  engine: IReaderEngine;
}

/** The `?` popup inside the reader (open state: ../overlay-state) */
export function KeyHelp(props: KeyHelpProps) {
  if (!keyHelpOpen.value) return null;
  const close = () => {
    keyHelpOpen.value = false;
  };
  return (
    <div class="nova-keyhelp-layer" onClick={(e) => e.target === e.currentTarget && close()}>
      <KeyHelpTable
        mode={props.engine.mode.value}
        keymap={keymapSignal.value}
        onClose={close}
        onEdit={() => {
          close();
          openAllSettings('keyboard');
        }}
      />
    </div>
  );
}
