/**
 * Key bindings: grammar, matching, conflicts, display and migration.
 *
 *   binding := chord | chord " " chord          (a two-key sequence, e.g. "g g")
 *   chord   := (mod "+")* key                   mods in fixed order: Mod, Ctrl, Alt, Shift
 *   Mod     := Ctrl on Windows / Linux, ⌘ on macOS ("Ctrl+x" means the same as "Mod+x"
 *              off macOS; on macOS it is the Control key)
 *   key     := KeyboardEvent.key; " " is "Space"; letters are lower-case with Shift kept
 *              ("Shift+g"); other single characters drop Shift ("?"); named keys are
 *              verbatim (ArrowUp, F3, Backspace)
 *
 * Matching is case-sensitive ("g" and "Shift+g" are different keys). A Shift chord
 * nothing is bound to falls back to the same key without Shift.
 */
import { ACTIONS, actionDef, isActionId, type ActionDef, type ActionId, type KeyScope } from './actions';
import type { ReaderMode } from './types';

/** Overrides only: an action that is absent uses its default keys; [] unbinds it */
export type Keymap = Partial<Record<ActionId, string[]>>;

export interface KeyContext {
  mode: ReaderMode;
  scope: KeyScope;
}

/** Pending first chord of a sequence */
export interface MatchState {
  prefix: string | null;
  at: number;
}

export const EMPTY_MATCH_STATE: MatchState = { prefix: null, at: 0 };
export const SEQUENCE_TIMEOUT_MS = 600;
export const MAX_KEYS_PER_ACTION = 4;

const ALL_MODES: readonly ReaderMode[] = ['rsvp', 'guided', 'split', 'prose'];
const MOD_ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS']);

export function detectMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const uaData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = uaData?.platform || navigator.platform || '';
  return /mac|iphone|ipad/i.test(platform);
}

function isLetter(ch: string): boolean {
  return ch.length === 1 && ch.toLowerCase() !== ch.toUpperCase();
}

function buildChord(mods: Set<string>, rawKey: string): string {
  let key = rawKey === ' ' || rawKey === 'Spacebar' ? 'Space' : rawKey;
  if (key.length === 1) {
    if (isLetter(key)) {
      // An upper-case letter in a stored binding means Shift
      if (key !== key.toLowerCase()) mods.add('Shift');
      key = key.toLowerCase();
    } else {
      // "?" already says Shift on most layouts
      mods.delete('Shift');
    }
  }
  const ordered = MOD_ORDER.filter((m) => mods.has(m));
  return [...ordered, key].join('+');
}

/** The chord a key event stands for; '' for a bare modifier key */
export function eventToChord(e: KeyboardEvent, isMac: boolean = detectMac()): string {
  const key = e.key;
  if (!key || MODIFIER_KEYS.has(key) || key === 'Dead' || key === 'Unidentified') return '';
  const mods = new Set<string>();
  if (isMac) {
    if (e.metaKey) mods.add('Mod');
    if (e.ctrlKey) mods.add('Ctrl');
  } else {
    if (e.ctrlKey) mods.add('Mod');
    if (e.metaKey) mods.add('Meta');
  }
  if (e.altKey) mods.add('Alt');
  if (e.shiftKey) mods.add('Shift');
  // Caps Lock gives an upper-case key without Shift; that is still the plain letter
  const plain = key.length === 1 && isLetter(key) && !e.shiftKey ? key.toLowerCase() : key;
  return buildChord(mods, plain);
}

function normalizeChord(chord: string, isMac: boolean): string {
  let rest = chord;
  const mods = new Set<string>();
  for (;;) {
    const plus = rest.indexOf('+');
    // A trailing "+" is the key itself ("Mod++")
    if (plus <= 0 || plus === rest.length - 1) break;
    const head = rest.slice(0, plus);
    const mod = head === 'Cmd' || head === 'Command' ? 'Mod' : head === 'Control' ? 'Ctrl' : head;
    if (!(MOD_ORDER as readonly string[]).includes(mod)) break;
    mods.add(mod);
    rest = rest.slice(plus + 1);
  }
  if (!isMac && mods.has('Ctrl')) {
    mods.delete('Ctrl');
    mods.add('Mod');
  }
  return buildChord(mods, rest);
}

/** Canonical form of a binding: chords normalized, single spaces between them */
export function normalizeBinding(binding: string, isMac: boolean = detectMac()): string {
  if (binding === ' ') return 'Space';
  return binding
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((c) => normalizeChord(c, isMac))
    .join(' ');
}

/** The keys an action answers to right now */
export function keysFor(id: ActionId, keymap: Keymap): string[] {
  const def = actionDef(id);
  const override = def.fixed ? undefined : keymap[id];
  return [...(override ?? def.defaultKeys)];
}

function inMode(def: ActionDef, mode: ReaderMode): boolean {
  return def.modes === 'all' || def.modes.includes(mode);
}

interface Candidate {
  def: ActionDef;
  chords: string[];
  /** Lower wins: scope of the context first, then keys the user chose, then list order */
  rank: number;
}

function candidatesFor(ctx: KeyContext, keymap: Keymap, isMac: boolean): Candidate[] {
  const out: Candidate[] = [];
  ACTIONS.forEach((def, order) => {
    if (!inMode(def, ctx.mode)) return;
    // Outside the normal view, its own actions win and reader actions still apply behind them
    if (def.scope !== ctx.scope && def.scope !== 'reader') return;
    const scopeRank = def.scope === ctx.scope ? 0 : 1;
    const chosen = !def.fixed && keymap[def.id] !== undefined ? 0 : 1;
    for (const binding of keysFor(def.id, keymap)) {
      const chords = normalizeBinding(binding, isMac).split(' ').filter(Boolean);
      if (chords.length === 0) continue;
      out.push({ def, chords, rank: scopeRank * 100000 + chosen * 1000 + order });
    }
  });
  return out.sort((a, b) => a.rank - b.rank);
}

function matchChord(
  chord: string,
  candidates: Candidate[],
): { action: ActionId | null; pending: boolean } {
  const direct = candidates.find((c) => c.chords.length === 1 && c.chords[0] === chord);
  if (direct) return { action: direct.def.id, pending: false };
  const starts = candidates.some((c) => c.chords.length === 2 && c.chords[0] === chord);
  return { action: null, pending: starts };
}

/**
 * Which action a key event triggers in this context. `pending` means the key is the
 * first half of a sequence: swallow it and pass the returned state to the next call.
 */
export function resolve(
  e: KeyboardEvent,
  ctx: KeyContext,
  keymap: Keymap,
  state: MatchState,
  now: number = typeof performance !== 'undefined' ? performance.now() : Date.now(),
  isMac: boolean = detectMac(),
): { action: ActionId | null; pending: boolean; state: MatchState } {
  const chord = eventToChord(e, isMac);
  if (!chord) return { action: null, pending: false, state };
  const candidates = candidatesFor(ctx, keymap, isMac);

  if (state.prefix !== null && now - state.at <= SEQUENCE_TIMEOUT_MS) {
    const second = candidates.find(
      (c) => c.chords.length === 2 && c.chords[0] === state.prefix && c.chords[1] === chord,
    );
    if (second) return { action: second.def.id, pending: false, state: EMPTY_MATCH_STATE };
  }

  let found = matchChord(chord, candidates);
  let used = chord;
  if (!found.action && !found.pending && chord.includes('Shift+')) {
    used = chord.replace('Shift+', '');
    found = matchChord(used, candidates);
  }
  if (found.action) return { action: found.action, pending: false, state: EMPTY_MATCH_STATE };
  if (found.pending) return { action: null, pending: true, state: { prefix: used, at: now } };
  return { action: null, pending: false, state: EMPTY_MATCH_STATE };
}

export interface KeyConflict {
  key: string;
  scope: KeyScope;
  modes: ReaderMode[];
  actions: ActionId[];
}

/**
 * Keys that trigger more than one action in the same scope and mode. The same key on
 * actions of different modes (↑ in Reader and in RSVP) is not a conflict. A single key
 * that is also the start of a sequence counts.
 */
export function findConflicts(keymap: Keymap, isMac: boolean = detectMac()): KeyConflict[] {
  const slots = new Map<string, { key: string; scope: KeyScope; uses: { def: ActionDef; whole: boolean }[] }>();
  for (const def of ACTIONS) {
    for (const binding of keysFor(def.id, keymap)) {
      const chords = normalizeBinding(binding, isMac).split(' ').filter(Boolean);
      if (chords.length === 0) continue;
      const add = (key: string, whole: boolean) => {
        const slotId = `${def.scope}\n${key}`;
        const slot = slots.get(slotId) ?? { key, scope: def.scope, uses: [] };
        if (!slot.uses.some((u) => u.def === def && u.whole === whole)) slot.uses.push({ def, whole });
        slots.set(slotId, slot);
      };
      add(chords.join(' '), true);
      // "g g" also occupies "g" against single-key bindings
      if (chords.length === 2) add(chords[0], false);
    }
  }

  const out: KeyConflict[] = [];
  for (const slot of slots.values()) {
    if (!slot.uses.some((u) => u.whole)) continue;
    const modes: ReaderMode[] = [];
    const actions = new Set<ActionId>();
    for (const mode of ALL_MODES) {
      const here = slot.uses.filter((u) => inMode(u.def, mode));
      const distinct = new Set(here.map((u) => u.def.id));
      if (distinct.size > 1 && here.some((u) => u.whole)) {
        modes.push(mode);
        distinct.forEach((id) => actions.add(id));
      }
    }
    if (modes.length > 0) out.push({ key: slot.key, scope: slot.scope, modes, actions: [...actions] });
  }
  return out;
}

const KEY_LABELS: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Space: 'Space',
};

function formatChord(chord: string, isMac: boolean): string {
  const parts = chord.split('+');
  // A trailing "+" key leaves two empty parts
  const key = chord.endsWith('+') ? '+' : parts[parts.length - 1];
  const mods = chord.endsWith('+') ? parts.slice(0, -2) : parts.slice(0, -1);
  let label = KEY_LABELS[key] ?? key;
  let shown = mods;
  if (key.length === 1 && isLetter(key)) {
    if (mods.length === 1 && mods[0] === 'Shift') {
      shown = [];
      label = key.toUpperCase();
    } else if (mods.length > 0) {
      label = key.toUpperCase();
    }
  }
  const modLabel = (m: string): string => {
    if (isMac) return m === 'Mod' ? '⌘' : m === 'Ctrl' ? '⌃' : m === 'Alt' ? '⌥' : m === 'Shift' ? '⇧' : m;
    return m === 'Mod' ? 'Ctrl' : m;
  };
  return isMac ? shown.map(modLabel).join('') + label : [...shown.map(modLabel), label].join('+');
}

/** A binding as shown to the user: "Ctrl+K" / "⌘K", "G", "g g", "↑" */
export function formatKey(binding: string, isMac: boolean = detectMac()): string {
  return normalizeBinding(binding, isMac)
    .split(' ')
    .filter(Boolean)
    .map((c) => formatChord(c, isMac))
    .join(' ');
}

/** Keeps only well-formed overrides of known, reassignable actions */
export function sanitizeKeymap(raw: unknown, isMac: boolean = detectMac()): Keymap {
  const out: Keymap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (!isActionId(id) || actionDef(id).fixed || !Array.isArray(keys)) continue;
    const clean: string[] = [];
    for (const k of keys) {
      if (typeof k !== 'string' || k.length === 0 || k.length > 40) continue;
      const norm = normalizeBinding(k, isMac);
      if (norm && !clean.includes(norm)) clean.push(norm);
      if (clean.length >= MAX_KEYS_PER_ACTION) break;
    }
    out[id] = clean;
  }
  return out;
}

/** v2 key setting -> [action, the key it had by default] */
const LEGACY_KEY_ACTIONS: Record<string, readonly [ActionId, string]> = {
  keyPause: ['playback.toggle', 'Space'],
  keySlower: ['speed.slower', 's'],
  keyFaster: ['speed.faster', 'd'],
  keyWordBack: ['nav.wordBack', 'ArrowLeft'],
  keyWordForward: ['nav.wordForward', 'ArrowRight'],
  keyParagraphBack: ['nav.paragraphBack', 'ArrowUp'],
  keyParagraphForward: ['nav.paragraphForward', 'ArrowDown'],
  keyRewindSentence: ['nav.rewindSentence', 'r'],
  keyToggleMode: ['mode.cycle', 'm'],
  keyBookmark: ['bookmark.sentence', 'b'],
  keyToggleTts: ['toggle.tts', 'v'],
  keyToggleTargetRamp: ['speed.toggleRamp', 'w'],
  keyToggleCitations: ['toggle.citations', 'c'],
};

/** In v2 a rebound paragraph key also worked in Reader, next to Shift+arrows */
const LEGACY_READER_TWINS: Partial<Record<ActionId, ActionId>> = {
  'nav.paragraphBack': 'reader.paragraphBack',
  'nav.paragraphForward': 'reader.paragraphForward',
};

/**
 * The 13 single-key settings of v2 as keymap overrides. A key left at its default
 * gives no override; a rebound one replaces the old default key and keeps the
 * action's other default keys (the alternates that were hard-coded in v2).
 */
export function migrateLegacyKeys(raw: Record<string, unknown>): Keymap {
  const out: Keymap = {};
  for (const [field, [actionId, oldDefault]] of Object.entries(LEGACY_KEY_ACTIONS)) {
    const value = raw[field];
    if (typeof value !== 'string' || value.length === 0) continue;
    // v2 matched single characters without regard to case
    const chord = normalizeBinding(value.length === 1 ? value.toLowerCase() : value, false);
    if (!chord || chord === oldDefault) continue;
    const rest = actionDef(actionId).defaultKeys.filter((k) => k !== oldDefault && k !== `Shift+${oldDefault}`);
    out[actionId] = [chord, ...rest].slice(0, MAX_KEYS_PER_ACTION);
    const twin = LEGACY_READER_TWINS[actionId];
    if (twin) out[twin] = [chord, ...actionDef(twin).defaultKeys].slice(0, MAX_KEYS_PER_ACTION);
  }
  return out;
}
