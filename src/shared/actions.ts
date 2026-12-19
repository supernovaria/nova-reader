/**
 * Every keyboard-reachable action of the reader: the one list behind the key
 * dispatcher, the keyboard editor, the `?` table and the hints on controls.
 * Key strings follow the grammar in keymap.ts.
 */
import type { ReaderMode } from './types';

/** What a key press changed, for the transient feedback on the bar */
export type FlashKind = 'mode' | 'wpm' | 'textSize' | 'toggle';

/** reader: the normal reading view; card: a chooser card is up; search: the search bar is open */
export type KeyScope = 'reader' | 'card' | 'search';

export type ActionGroup = 'playback' | 'speed' | 'navigate' | 'scroll' | 'mode' | 'text' | 'tools' | 'cards';

export type ActionId =
  | 'playback.toggle'
  | 'playback.toggleInPlace'
  | 'speed.slower'
  | 'speed.faster'
  | 'speed.toggleRamp'
  | 'nav.wordBack'
  | 'nav.wordForward'
  | 'nav.paragraphBack'
  | 'nav.paragraphForward'
  | 'reader.lineUp'
  | 'reader.lineDown'
  | 'reader.paragraphBack'
  | 'reader.paragraphForward'
  | 'reader.jumpToLine'
  | 'nav.rewindSentence'
  | 'nav.goBack'
  | 'scroll.glideDown'
  | 'scroll.glideUp'
  | 'scroll.halfPageDown'
  | 'scroll.halfPageUp'
  | 'scroll.top'
  | 'scroll.bottom'
  | 'mode.cycle'
  | 'mode.rsvp'
  | 'mode.guided'
  | 'mode.split'
  | 'mode.reader'
  | 'text.smaller'
  | 'text.larger'
  | 'toggle.citations'
  | 'toggle.asides'
  | 'toggle.tts'
  | 'bookmark.sentence'
  | 'palette.open'
  | 'search.open'
  | 'search.next'
  | 'search.prev'
  | 'search.stepNext'
  | 'search.stepPrev'
  | 'settings.open'
  | 'help.keys'
  | 'hover.show'
  | 'doc.continueOnPhone'
  | 'card.prev'
  | 'card.next'
  | 'card.confirm'
  | 'ui.close';

export interface ActionDef {
  id: ActionId;
  label: string;
  group: ActionGroup;
  modes: readonly ReaderMode[] | 'all';
  scope: KeyScope;
  defaultKeys: readonly string[];
  /** hold: the handler returns a stop function, called on key up / blur */
  kind: 'press' | 'hold';
  /** OS auto-repeat re-fires the action */
  repeat?: boolean;
  flash?: FlashKind;
  /** Not reassignable */
  fixed?: boolean;
  /** Fires even while typing in a field */
  allowInEditable?: boolean;
  /** Only on these hosts (absent: everywhere); hidden from the key table and editor elsewhere */
  platforms?: readonly ('extension' | 'web')[];
}

const PACED: readonly ReaderMode[] = ['rsvp', 'guided', 'split'];
const READER: readonly ReaderMode[] = ['prose'];

function def(
  id: ActionId,
  label: string,
  group: ActionGroup,
  defaultKeys: readonly string[],
  extra: Partial<ActionDef> = {},
): ActionDef {
  return { id, label, group, modes: 'all', scope: 'reader', defaultKeys, kind: 'press', ...extra };
}

/** Order matters twice: it is the display order, and the earlier action wins a tie */
export const ACTIONS: readonly ActionDef[] = [
  def('playback.toggle', 'Play / pause', 'playback', ['Space']),
  def('playback.toggleInPlace', 'Play / pause in place', 'playback', ['.']),

  def('speed.slower', 'Slower', 'speed', ['s', ','], { repeat: true, flash: 'wpm' }),
  def('speed.faster', 'Faster', 'speed', ['d', '/'], { repeat: true, flash: 'wpm' }),
  def('speed.toggleRamp', 'Toggle speed ramp', 'speed', ['w'], { flash: 'wpm' }),

  def('nav.wordBack', 'Previous word', 'navigate', ['ArrowLeft'], { repeat: true }),
  def('nav.wordForward', 'Next word', 'navigate', ['ArrowRight'], { repeat: true }),
  def('nav.paragraphBack', 'Previous paragraph', 'navigate', ['ArrowUp', 'Shift+ArrowUp'], { modes: PACED, repeat: true }),
  def('nav.paragraphForward', 'Next paragraph', 'navigate', ['ArrowDown', 'Shift+ArrowDown'], { modes: PACED, repeat: true }),
  def('reader.lineUp', 'Line up', 'navigate', ['ArrowUp'], { modes: READER, repeat: true }),
  def('reader.lineDown', 'Line down', 'navigate', ['ArrowDown'], { modes: READER, repeat: true }),
  def('reader.paragraphBack', 'Previous paragraph', 'navigate', ['Shift+ArrowUp'], { modes: READER, repeat: true }),
  def('reader.paragraphForward', 'Next paragraph', 'navigate', ['Shift+ArrowDown'], { modes: READER, repeat: true }),
  def('reader.jumpToLine', 'Back to your line', 'navigate', ["'"], { modes: READER }),
  def('nav.rewindSentence', 'Rewind sentence', 'navigate', ['r'], { repeat: true }),
  def('nav.goBack', 'Go back', 'navigate', ['Backspace']),

  def('scroll.glideDown', 'Scroll down', 'scroll', ['j'], { kind: 'hold' }),
  def('scroll.glideUp', 'Scroll up', 'scroll', ['k'], { kind: 'hold' }),
  def('scroll.halfPageDown', 'Half page down', 'scroll', ['Ctrl+d'], { repeat: true }),
  def('scroll.halfPageUp', 'Half page up', 'scroll', ['Ctrl+u'], { repeat: true }),
  def('scroll.top', 'Top', 'scroll', ['g g']),
  def('scroll.bottom', 'Bottom', 'scroll', ['Shift+g']),

  def('mode.cycle', 'Next mode', 'mode', ['m'], { flash: 'mode' }),
  def('mode.rsvp', 'RSVP', 'mode', ['1'], { flash: 'mode' }),
  def('mode.guided', 'Guided', 'mode', ['2'], { flash: 'mode' }),
  def('mode.split', 'Split', 'mode', ['3'], { flash: 'mode' }),
  def('mode.reader', 'Reader', 'mode', ['4'], { flash: 'mode' }),

  def('text.smaller', 'Smaller text', 'text', ['-', '['], { repeat: true, flash: 'textSize' }),
  def('text.larger', 'Larger text', 'text', ['=', ']'], { repeat: true, flash: 'textSize' }),

  def('toggle.citations', 'Hide citations', 'tools', ['c'], { flash: 'toggle' }),
  def('toggle.asides', 'Dim asides', 'tools', ['a'], { flash: 'toggle' }),
  def('toggle.tts', 'Read aloud', 'tools', ['v'], { flash: 'toggle' }),
  def('bookmark.sentence', 'Bookmark sentence', 'tools', ['b']),
  def('palette.open', 'Command palette', 'tools', ['Mod+k'], { allowInEditable: true }),
  def('search.open', 'Search', 'tools', ['Mod+f'], { allowInEditable: true }),
  def('search.next', 'Next match', 'tools', ['F3', 'Mod+g'], { allowInEditable: true, repeat: true }),
  def('search.prev', 'Previous match', 'tools', ['Shift+F3', 'Mod+Shift+g'], { allowInEditable: true, repeat: true }),
  def('search.stepNext', 'Next match', 'tools', ['Enter'], { scope: 'search', allowInEditable: true, repeat: true }),
  def('search.stepPrev', 'Previous match', 'tools', ['Shift+Enter'], { scope: 'search', allowInEditable: true, repeat: true }),
  def('settings.open', 'All settings', 'tools', ['Mod+,'], { allowInEditable: true }),
  def('help.keys', 'Keyboard shortcuts', 'tools', ['?']),
  def('hover.show', 'Show card for nearest reference', 'tools', ['i']),
  // No default key: reached from the palette and the reading context menu
  def('doc.continueOnPhone', 'Continue on phone', 'tools', [], { platforms: ['extension'] }),

  def('card.prev', 'Previous card', 'cards', ['ArrowLeft', 'ArrowUp'], { scope: 'card', repeat: true }),
  def('card.next', 'Next card', 'cards', ['ArrowRight', 'ArrowDown'], { scope: 'card', repeat: true }),
  def('card.confirm', 'Open / continue', 'cards', ['Enter', 'Space'], { scope: 'card' }),

  def('ui.close', 'Close', 'tools', ['Escape'], { fixed: true, allowInEditable: true }),
];

const ACTION_BY_ID = new Map<ActionId, ActionDef>(ACTIONS.map((a) => [a.id, a]));

export function actionDef(id: ActionId): ActionDef {
  const found = ACTION_BY_ID.get(id);
  if (!found) throw new Error(`Unknown action: ${id}`);
  return found;
}

/** Whether the action exists on this host ('extension' or 'web') */
export function actionOnPlatform(a: ActionDef, kind: 'extension' | 'web'): boolean {
  return !a.platforms || a.platforms.includes(kind);
}

/** Actions with no default key on purpose (reached from the palette / menus) */
export const UNBOUND_BY_DEFAULT: ReadonlySet<ActionId> = new Set<ActionId>(['doc.continueOnPhone']);

export function isActionId(id: string): id is ActionId {
  return ACTION_BY_ID.has(id as ActionId);
}

export const ACTION_GROUP_LABELS: Record<ActionGroup, string> = {
  playback: 'Playback',
  speed: 'Speed',
  navigate: 'Navigate',
  scroll: 'Scroll',
  mode: 'Mode',
  text: 'Text',
  tools: 'Tools',
  cards: 'Cards',
};
